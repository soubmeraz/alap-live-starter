const socket = io();
const $ = id => document.getElementById(id);
let localStream, screenStream, joined = false, muted = false, cameraOff = false;
const peers = new Map();
const pendingCandidates = new Map();
let myName = "Guest", roomName = "lobby";
const config = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

function addSystem(text){ const el=document.createElement("div");el.className="system";el.textContent=text;$("messages").append(el); }
function addMessage({name,message,at}){const wrap=document.createElement("div");wrap.className="msg";const head=document.createElement("div");head.className="msghead";head.textContent=`${name} · ${new Date(at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}`;const body=document.createElement("div");body.textContent=message;wrap.append(head,body);$("messages").append(wrap);$("messages").scrollTop=$("messages").scrollHeight;}
function makeTile(id,name,stream){let tile=document.getElementById("tile-"+id);if(!tile){tile=document.createElement("div");tile.className="tile remoteTile";tile.id="tile-"+id;const v=document.createElement("video");v.autoplay=true;v.playsInline=true;tile.append(v);const label=document.createElement("div");label.className="tilelabel";label.textContent=name;tile.append(label);$("tiles").append(tile);}tile.querySelector("video").srcObject=stream;}
function removePeer(id){const pc=peers.get(id);if(pc)pc.close();peers.delete(id);pendingCandidates.delete(id);document.getElementById("tile-"+id)?.remove();if(!$("tiles").querySelector(".remoteTile"))$("emptyTile").hidden=false;}
async function createPeer(id, initiate=false){
  if(peers.has(id))return peers.get(id);
  const pc=new RTCPeerConnection(config);peers.set(id,pc);pendingCandidates.set(id,[]);
  if(localStream)localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
  if(screenStream)screenStream.getTracks().forEach(t=>pc.addTrack(t,screenStream));
  pc.onicecandidate=e=>{if(e.candidate)socket.emit("ice-candidate",{to:id,candidate:e.candidate});};
  pc.ontrack=e=>{makeTile(id,"Participant",e.streams[0]);$("emptyTile").hidden=true;};
  pc.onconnectionstatechange=()=>{if(["failed","closed","disconnected"].includes(pc.connectionState))removePeer(id);};
  if(initiate){const offer=await pc.createOffer();await pc.setLocalDescription(offer);socket.emit("webrtc-offer",{to:id,offer:pc.localDescription});}
  return pc;
}
async function startMedia(){
 try{localStream=await navigator.mediaDevices.getUserMedia({video:true,audio:true});$("localVideo").srcObject=localStream;$("micBtn").disabled=$("camBtn").disabled=$("shareBtn").disabled=$("leaveBottom").disabled=false;}
 catch(err){addSystem("Camera/microphone unavailable: "+err.message+". You can still join and chat; check browser permissions.");$("shareBtn").disabled=$("leaveBottom").disabled=false;}
}
async function join(){
 if(joined)return;myName=$("nameInput").value.trim()||"Guest";roomName=$("roomInput").value.trim()||"lobby";joined=true;
 $("joinPanel").hidden=true;$("selfName").textContent=myName;$("roomBadge").textContent="Room: "+roomName;
 await startMedia();socket.emit("join-room",{room:roomName,name:myName});addSystem(`You joined room "${roomName}".`);
}
$("joinBtn").onclick=join;
socket.on("room-users",async users=>{for(const u of users){await createPeer(u.id,true);const t=document.getElementById("tile-"+u.id);if(t)t.querySelector(".tilelabel").textContent=u.name;}});
socket.on("user-joined",u=>{addSystem(`${u.name} joined the room.`);});
socket.on("participants",list=>{ $("count").textContent=list.length; $("peopleList").innerHTML="";list.forEach(p=>{const d=document.createElement("div");d.className="person";d.textContent=p.name+(p.id===socket.id?" (You)":"");$("peopleList").append(d);});});
socket.on("webrtc-offer",async({from,offer})=>{const pc=await createPeer(from);await pc.setRemoteDescription(offer);const answer=await pc.createAnswer();await pc.setLocalDescription(answer);socket.emit("webrtc-answer",{to:from,answer:pc.localDescription});for(const c of pendingCandidates.get(from)||[])await pc.addIceCandidate(c).catch(()=>{});pendingCandidates.set(from,[]);});
socket.on("webrtc-answer",async({from,answer})=>{const pc=peers.get(from);if(pc){await pc.setRemoteDescription(answer);for(const c of pendingCandidates.get(from)||[])await pc.addIceCandidate(c).catch(()=>{});pendingCandidates.set(from,[]);}});
socket.on("ice-candidate",async({from,candidate})=>{const pc=peers.get(from);if(pc?.remoteDescription)await pc.addIceCandidate(candidate).catch(()=>{});else{if(!pendingCandidates.has(from))pendingCandidates.set(from,[]);pendingCandidates.get(from).push(candidate);}});
socket.on("user-left",u=>{addSystem(`${u.name} left.`);removePeer(u.id);});
socket.on("chat-message",m=>addMessage(m));
$("chatForm").onsubmit=e=>{e.preventDefault();const message=$("chatInput").value.trim();if(!message)return;socket.emit("chat-message",{message});$("chatInput").value="";};
$("micBtn").onclick=()=>{muted=!muted;localStream?.getAudioTracks().forEach(t=>t.enabled=!muted);$("micBtn").querySelector("small").textContent=muted?"Unmute":"Mute";};
$("camBtn").onclick=()=>{cameraOff=!cameraOff;localStream?.getVideoTracks().forEach(t=>t.enabled=!cameraOff);$("camBtn").querySelector("small").textContent=cameraOff?"Start video":"Stop video";};
async function startShare(){try{screenStream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});$("shareBox").hidden=false;$("screenVideo").srcObject=screenStream;for(const pc of peers.values())screenStream.getTracks().forEach(t=>pc.addTrack(t,screenStream));screenStream.getVideoTracks()[0].onended=stopShare;}catch(e){addSystem("Screen sharing cancelled or unavailable.");}}
function stopShare(){if(screenStream){screenStream.getTracks().forEach(t=>t.stop());screenStream=null;}$("shareBox").hidden=true;$("screenVideo").srcObject=null;}
$("shareBtn").onclick=()=>screenStream?stopShare():startShare();$("stopShare").onclick=stopShare;
$("chatFocus").onclick=()=>switchTab("chat");
function switchTab(tab){document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===tab));$("chatPane").hidden=tab!=="chat";$("peoplePane").hidden=tab!=="people";}
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>switchTab(b.dataset.tab));
async function leave(){if(!joined)return;stopShare();localStream?.getTracks().forEach(t=>t.stop());for(const id of [...peers.keys()])removePeer(id);socket.disconnect();$("leave").disabled=$("leaveBottom").disabled=true;addSystem("You left. Refresh the page to join again.");}
$("leave").onclick=$("leaveBottom").onclick=leave;
$("copyInvite").onclick=async()=>{const url=new URL(location.href);url.searchParams.set("room",roomName||$("roomInput").value||"lobby");try{await navigator.clipboard.writeText(url.toString());$("copyInvite").textContent="Copied!";}catch{$("copyInvite").textContent=url.toString();}};
const params=new URLSearchParams(location.search);if(params.get("room"))$("roomInput").value=params.get("room");
window.addEventListener("beforeunload",()=>{localStream?.getTracks().forEach(t=>t.stop());screenStream?.getTracks().forEach(t=>t.stop());});
