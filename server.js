import express from "express";
import http from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();

app.use(express.static(path.join(__dirname, "public")));
app.get('/', (req, res) => { res.sendFile('index.html', {root: path.join(__dirname, 'public')}); });
app.get("/health", (_req, res) => res.json({ ok: true, app: "Alap Live" }));

io.on("connection", socket => {
  let roomId = null;
  let displayName = "Guest";

  socket.on("join-room", ({ room, name }) => {
    roomId = String(room || "lobby").trim().slice(0, 80);
    displayName = String(name || "Guest").trim().slice(0, 40);
    socket.join(roomId);
    if (!rooms.has(roomId)) rooms.set(roomId, new Map());
    rooms.get(roomId).set(socket.id, { id: socket.id, name: displayName });
    socket.emit("room-users", [...rooms.get(roomId).values()].filter(u => u.id !== socket.id));
    socket.to(roomId).emit("user-joined", { id: socket.id, name: displayName });
    io.to(roomId).emit("participants", [...rooms.get(roomId).values()]);
  });

  // WebRTC signaling relay only; media flows peer-to-peer.
  socket.on("webrtc-offer", ({ to, offer }) => io.to(to).emit("webrtc-offer", { from: socket.id, offer }));
  socket.on("webrtc-answer", ({ to, answer }) => io.to(to).emit("webrtc-answer", { from: socket.id, answer }));
  socket.on("ice-candidate", ({ to, candidate }) => io.to(to).emit("ice-candidate", { from: socket.id, candidate }));
  socket.on("chat-message", ({ message }) => {
    if (!roomId) return;
    const payload = { id: socket.id, name: displayName, message: String(message || "").slice(0, 1000), at: new Date().toISOString() };
    io.to(roomId).emit("chat-message", payload);
  });
  socket.on("disconnect", () => {
    if (!roomId || !rooms.has(roomId)) return;
    rooms.get(roomId).delete(socket.id);
    socket.to(roomId).emit("user-left", { id: socket.id, name: displayName });
    io.to(roomId).emit("participants", [...rooms.get(roomId).values()]);
    if (!rooms.get(roomId).size) rooms.delete(roomId);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Alap Live running at http://localhost:${PORT}`));
