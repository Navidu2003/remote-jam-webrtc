/**
 * Remote Jam — client-side WebRTC logic
 * --------------------------------------
 * Architecture: full-mesh peer-to-peer. Every participant opens one
 * RTCPeerConnection to every other participant in the room. Works well
 * for small groups (2-6 people); for larger rooms you would switch to
 * an SFU (media server), which is out of scope for this assignment.
 *
 * Signaling transport: Socket.io, see server.js
 */

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  // NOTE: STUN alone is enough for most direct connections. For users
  // behind restrictive/symmetric NATs you'd add a TURN relay here, e.g.:
  // { urls: "turn:your-turn-server:3478", username: "user", credential: "pass" }
];

const el = (id) => document.getElementById(id);

// ---- Lobby elements ----
const lobbyScreen = el("lobby");
const callScreen = el("call");
const joinForm = el("join-form");
const nameInput = el("name-input");
const roomInput = el("room-input");
const randomRoomBtn = el("random-room-btn");
const deviceStatus = el("device-status");
const deviceStatusText = el("device-status-text");

// ---- Call elements ----
const roomLabel = el("room-label");
const participantCount = el("participant-count");
const videoGrid = el("video-grid");
const chatPanel = el("chat-panel");
const chatLog = el("chat-log");
const chatForm = el("chat-form");
const chatInput = el("chat-input");
const closeChatBtn = el("close-chat-btn");
const chatToggleBtn = el("chat-toggle-btn");
const micBtn = el("mic-btn");
const camBtn = el("cam-btn");
const screenshareBtn = el("screenshare-btn");
const leaveBtn = el("leave-btn");
const toast = el("toast");

let socket = null;
let localStream = null;
let screenStream = null;
let myName = "Guest";
let myRoom = "";
let micOn = true;
let camOn = true;

/** peerId -> { pc: RTCPeerConnection, videoEl, name } */
const peers = new Map();

// ------------------------------------------------------------------
// Lobby: pre-flight camera/mic check + join
// ------------------------------------------------------------------
randomRoomBtn.addEventListener("click", () => {
  roomInput.value = "jam-" + Math.random().toString(36).slice(2, 8);
});

async function checkDevices() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    stream.getTracks().forEach((t) => t.stop()); // just testing access, release immediately
    deviceStatus.className = "status-dot status-ok";
    deviceStatusText.textContent = "Camera & microphone ready";
  } catch (err) {
    deviceStatus.className = "status-dot status-error";
    deviceStatusText.textContent = "Camera/mic blocked — check browser permissions";
  }
}
checkDevices();

joinForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  myName = nameInput.value.trim() || "Guest";
  myRoom = roomInput.value.trim();
  if (!myRoom) return;

  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (err) {
    showToast("Could not access camera/microphone: " + err.message);
    return;
  }

  enterCallScreen();
  addLocalVideoTile();
  connectSignaling();
});

function enterCallScreen() {
  lobbyScreen.classList.add("hidden");
  callScreen.classList.remove("hidden");
  roomLabel.textContent = myRoom;
}

// ------------------------------------------------------------------
// Video tile helpers
// ------------------------------------------------------------------
function makeTile(id, label, isLocal) {
  const tile = document.createElement("div");
  tile.className = "video-tile";
  tile.id = `tile-${id}`;

  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  if (isLocal) video.muted = true; // avoid hearing yourself

  const fallback = document.createElement("div");
  fallback.className = "avatar-fallback";
  fallback.textContent = (label || "?").slice(0, 1).toUpperCase();

  const tag = document.createElement("div");
  tag.className = "tile-label";
  tag.innerHTML = `<span class="mic-indicator">🎙️</span><span class="name-text">${escapeHtml(label)}${isLocal ? " (you)" : ""}</span>`;

  tile.appendChild(video);
  tile.appendChild(fallback);
  tile.appendChild(tag);
  videoGrid.appendChild(tile);
  return { tile, video, tag };
}

function addLocalVideoTile() {
  const { video } = makeTile("local", myName, true);
  video.srcObject = localStream;
}

function removeTile(id) {
  const tile = document.getElementById(`tile-${id}`);
  if (tile) tile.remove();
}

function updateParticipantCount() {
  const n = peers.size + 1;
  participantCount.textContent = `${n} in room`;
}

// ------------------------------------------------------------------
// Signaling (Socket.io)
// ------------------------------------------------------------------
function connectSignaling() {
  socket = io();

  socket.on("connect", () => {
    socket.emit("join-room", { roomId: myRoom, name: myName });
  });

  // List of users already in the room when I join -> I initiate offers to each
  socket.on("existing-users", (users) => {
    users.forEach((u) => createPeerConnection(u.id, u.name, true));
    updateParticipantCount();
  });

  // Someone new joined after me -> they will initiate the offer to me
  socket.on("user-joined", ({ id, name }) => {
    createPeerConnection(id, name, false);
    appendSystemMessage(`${name} joined the room`);
    updateParticipantCount();
  });

  socket.on("user-left", ({ id }) => {
    const peer = peers.get(id);
    if (peer) {
      appendSystemMessage(`${peer.name} left the room`);
      peer.pc.close();
      peers.delete(id);
      removeTile(id);
      updateParticipantCount();
    }
  });

  socket.on("signal", async ({ from, data }) => {
    let peer = peers.get(from);
    if (!peer) {
      // We received a signal before knowing about this peer (race condition) — create it now.
      peer = createPeerConnection(from, "Guest", false);
    }
    const pc = peer.pc;

    if (data.type === "offer") {
      await pc.setRemoteDescription(new RTCSessionDescription(data));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("signal", { to: from, data: pc.localDescription });
    } else if (data.type === "answer") {
      await pc.setRemoteDescription(new RTCSessionDescription(data));
    } else if (data.candidate) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(data));
      } catch (err) {
        console.warn("ICE candidate error", err);
      }
    }
  });

  socket.on("chat-message", ({ name, message, from }) => {
    appendChatMessage(name, message, from === socket.id);
  });

  socket.on("media-state", ({ from, audio, video }) => {
    const peer = peers.get(from);
    if (!peer) return;
    const tile = document.getElementById(`tile-${from}`);
    if (!tile) return;
    tile.classList.toggle("video-off", !video);
    const indicator = tile.querySelector(".mic-indicator");
    if (indicator) indicator.classList.toggle("muted", !audio);
  });
}

// ------------------------------------------------------------------
// RTCPeerConnection management (mesh)
// ------------------------------------------------------------------
function createPeerConnection(peerId, name, isInitiator) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  // Send our current tracks (camera/mic, or screen share if active)
  const streamToSend = screenStream || localStream;
  streamToSend.getTracks().forEach((track) => pc.addTrack(track, streamToSend));

  const { video, tag } = makeTile(peerId, name, false);

  pc.ontrack = (event) => {
    video.srcObject = event.streams[0];
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit("signal", { to: peerId, data: event.candidate });
    }
  };

  pc.onconnectionstatechange = () => {
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
      console.log(`Peer ${peerId} connection state: ${pc.connectionState}`);
    }
  };

  peers.set(peerId, { pc, video, tag, name });

  if (isInitiator) {
    pc.onnegotiationneeded = async () => {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit("signal", { to: peerId, data: pc.localDescription });
      } catch (err) {
        console.error("Negotiation error", err);
      }
    };
  }

  return peers.get(peerId);
}

function renegotiateAll() {
  // Used after swapping tracks (e.g. starting/stopping screen share)
  peers.forEach(({ pc }, peerId) => {
    const senders = pc.getSenders();
    const stream = screenStream || localStream;
    const videoTrack = stream.getVideoTracks()[0];
    const videoSender = senders.find((s) => s.track && s.track.kind === "video");
    if (videoSender && videoTrack) videoSender.replaceTrack(videoTrack);
  });
}

// ------------------------------------------------------------------
// Chat
// ------------------------------------------------------------------
chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const message = chatInput.value.trim();
  if (!message || !socket) return;
  socket.emit("chat-message", { roomId: myRoom, message });
  chatInput.value = "";
});

function appendChatMessage(name, message, isMe) {
  const div = document.createElement("div");
  div.className = "chat-msg";
  div.innerHTML = `<span class="who">${escapeHtml(isMe ? "You" : name)}</span>${escapeHtml(message)}`;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function appendSystemMessage(text) {
  const div = document.createElement("div");
  div.className = "chat-msg system";
  div.textContent = text;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

chatToggleBtn.addEventListener("click", () => {
  chatPanel.classList.toggle("hidden");
});
closeChatBtn.addEventListener("click", () => {
  chatPanel.classList.add("hidden");
});

// ------------------------------------------------------------------
// Mic / camera controls
// ------------------------------------------------------------------
micBtn.addEventListener("click", () => {
  micOn = !micOn;
  localStream.getAudioTracks().forEach((t) => (t.enabled = micOn));
  micBtn.setAttribute("aria-pressed", String(!micOn));
  el("mic-icon").textContent = micOn ? "🎙️" : "🔇";
  micBtn.querySelector(".control-label").textContent = micOn ? "Mute" : "Unmute";
  broadcastMediaState();
});

camBtn.addEventListener("click", () => {
  camOn = !camOn;
  localStream.getVideoTracks().forEach((t) => (t.enabled = camOn));
  camBtn.setAttribute("aria-pressed", String(!camOn));
  el("cam-icon").textContent = camOn ? "📷" : "🚫";
  camBtn.querySelector(".control-label").textContent = camOn ? "Camera" : "Camera off";
  document.getElementById("tile-local").classList.toggle("video-off", !camOn);
  broadcastMediaState();
});

function broadcastMediaState() {
  if (socket) socket.emit("media-state", { roomId: myRoom, audio: micOn, video: camOn });
}

// ------------------------------------------------------------------
// Screen share
// ------------------------------------------------------------------
screenshareBtn.addEventListener("click", async () => {
  if (!screenStream) {
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    } catch (err) {
      return; // user cancelled the picker
    }
    screenStream.getVideoTracks()[0].addEventListener("ended", stopScreenShare);
    document.getElementById("tile-local").querySelector("video").srcObject = screenStream;
    renegotiateAll();
    screenshareBtn.classList.add("active");
    screenshareBtn.querySelector(".control-label").textContent = "Sharing…";
  } else {
    stopScreenShare();
  }
});

function stopScreenShare() {
  if (screenStream) {
    screenStream.getTracks().forEach((t) => t.stop());
    screenStream = null;
  }
  document.getElementById("tile-local").querySelector("video").srcObject = localStream;
  renegotiateAll();
  screenshareBtn.classList.remove("active");
  screenshareBtn.querySelector(".control-label").textContent = "Share";
}

// ------------------------------------------------------------------
// Leave call
// ------------------------------------------------------------------
leaveBtn.addEventListener("click", () => {
  window.location.reload();
});

window.addEventListener("beforeunload", () => {
  peers.forEach(({ pc }) => pc.close());
  if (socket) socket.disconnect();
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
});

// ------------------------------------------------------------------
// Utils
// ------------------------------------------------------------------
function showToast(msg) {
  toast.textContent = msg;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 3500);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
