import express from "express";
import http from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN || true },
  pingInterval: 25000,
  pingTimeout: 20000
});

const rooms = new Map();            // roomId -> Map(sessionId -> participant)
const sockets = new Map();          // socketId -> { roomId, sessionId }
const reconnectTimers = new Map();  // sessionId -> timeout
const RECONNECT_GRACE_MS = 60_000;

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true, app: "Alap Live" }));

function clean(value, max, fallback) {
  return String(value ?? "").trim().slice(0, max) || fallback;
}
function roomParticipants(roomId) {
  return [...(rooms.get(roomId)?.values() || [])].map(p => ({
    participantId: p.sessionId,
    id: p.socketId,
    name: p.name,
    connected: Boolean(p.socketId),
    reconnecting: !p.socketId
  }));
}
function broadcastParticipants(roomId) {
  io.to(roomId).emit("participants", roomParticipants(roomId));
}
function removeParticipant(roomId, sessionId, reason = "left") {
  const room = rooms.get(roomId);
  if (!room) return;
  const participant = room.get(sessionId);
  if (!participant) return;
  if (participant.socketId) sockets.delete(participant.socketId);
  room.delete(sessionId);
  io.to(roomId).emit("user-left", {
    participantId: sessionId, id: participant.socketId, name: participant.name, reason
  });
  broadcastParticipants(roomId);
  if (!room.size) rooms.delete(roomId);
}
function detachSocket(socket, grace = true) {
  const info = sockets.get(socket.id);
  if (!info) return;
  sockets.delete(socket.id);
  const room = rooms.get(info.roomId);
  const p = room?.get(info.sessionId);
  if (!p || p.socketId !== socket.id) return;
  p.socketId = null;
  p.disconnectedAt = Date.now();
  socket.to(info.roomId).emit("user-temporarily-disconnected", {
    participantId: p.sessionId, id: socket.id, name: p.name, graceMs: RECONNECT_GRACE_MS
  });
  broadcastParticipants(info.roomId);

  const oldTimer = reconnectTimers.get(info.sessionId);
  if (oldTimer) clearTimeout(oldTimer);
  if (grace) {
    const timer = setTimeout(() => {
      reconnectTimers.delete(info.sessionId);
      const current = rooms.get(info.roomId)?.get(info.sessionId);
      if (current && !current.socketId) removeParticipant(info.roomId, info.sessionId, "expired");
    }, RECONNECT_GRACE_MS);
    timer.unref?.();
    reconnectTimers.set(info.sessionId, timer);
  }
}

io.on("connection", socket => {
  socket.on("join-room", (payload = {}, ack = () => {}) => {
    const roomId = clean(payload.room, 80, "lobby");
    const name = clean(payload.name, 40, "Guest");
    // Client-generated stable UUID persisted in localStorage; never trust it as authorization.
    const sessionId = clean(payload.sessionId, 100, crypto.randomUUID());

    // If this socket was already associated, detach its prior membership cleanly.
    detachSocket(socket, true);
    if (!rooms.has(roomId)) rooms.set(roomId, new Map());
    const room = rooms.get(roomId);
    let participant = room.get(sessionId);
    const isResume = Boolean(participant);

    if (participant?.socketId && participant.socketId !== socket.id) {
      const oldSocketId = participant.socketId;
      const oldSocket = io.sockets.sockets.get(oldSocketId);
      if (oldSocket) {
        sockets.delete(oldSocketId);
        oldSocket.leave(roomId);
        oldSocket.emit("session-replaced");
      }
    }

    const timer = reconnectTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    reconnectTimers.delete(sessionId);

    if (!participant) {
      participant = { sessionId, name, roomId, socketId: socket.id, createdAt: Date.now(), disconnectedAt: null };
      room.set(sessionId, participant);
    } else {
      participant.name = name;
      participant.socketId = socket.id;
      participant.disconnectedAt = null;
    }

    socket.join(roomId);
    sockets.set(socket.id, { roomId, sessionId });
    socket.data.roomId = roomId;
    socket.data.sessionId = sessionId;
    socket.data.name = name;

    // Give joining client active socket IDs for WebRTC offers.
    const others = roomParticipants(roomId).filter(p => p.participantId !== sessionId && p.connected);
    socket.emit("room-users", others);
    socket.to(roomId).emit(isResume ? "user-reconnected" : "user-joined", {
      participantId: sessionId, id: socket.id, name
    });
    broadcastParticipants(roomId);
    ack({ ok: true, roomId, sessionId, resumed: isResume, participants: roomParticipants(roomId) });
  });

  // WebRTC signaling is relayed to the currently connected socket for a participant.
  socket.on("webrtc-offer", ({ to, offer } = {}) => {
    if (typeof to === "string" && offer) io.to(to).emit("webrtc-offer", { from: socket.id, offer });
  });
  socket.on("webrtc-answer", ({ to, answer } = {}) => {
    if (typeof to === "string" && answer) io.to(to).emit("webrtc-answer", { from: socket.id, answer });
  });
  socket.on("ice-candidate", ({ to, candidate } = {}) => {
    if (typeof to === "string" && candidate) io.to(to).emit("ice-candidate", { from: socket.id, candidate });
  });

  socket.on("chat-message", ({ message } = {}) => {
    const info = sockets.get(socket.id);
    if (!info) return;
    const p = rooms.get(info.roomId)?.get(info.sessionId);
    if (!p) return;
    const text = String(message || "").trim().slice(0, 1000);
    if (!text) return;
    io.to(info.roomId).emit("chat-message", {
      participantId: p.sessionId, id: socket.id, name: p.name,
      message: text, at: new Date().toISOString()
    });
  });

  socket.on("leave-room", () => {
    const info = sockets.get(socket.id);
    if (!info) return;
    const timer = reconnectTimers.get(info.sessionId);
    if (timer) clearTimeout(timer);
    reconnectTimers.delete(info.sessionId);
    removeParticipant(info.roomId, info.sessionId, "left");
    socket.leave(info.roomId);
    sockets.delete(socket.id);
  });

  socket.on("disconnect", () => detachSocket(socket, true));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Alap Live running at http://localhost:${PORT}`));
