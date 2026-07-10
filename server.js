/**
 * Remote Jam - WebRTC Signaling Server
 * -------------------------------------
 * This server does NOT carry any audio/video/chat media itself.
 * Its only job is "signaling": helping browsers find each other and
 * exchange the metadata (SDP offers/answers, ICE candidates) needed
 * to set up a direct peer-to-peer WebRTC connection.
 *
 * Once the peer-to-peer connection is established, video, audio, and
 * chat all flow directly between browsers (or via a TURN relay if a
 * direct path isn't possible) — the server is no longer in the loop.
 */

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
});

const PORT = process.env.PORT || 3000;

// Serve the front-end
app.use(express.static(path.join(__dirname, "public")));

// In-memory room registry: { roomId: Set(socketId) }
const rooms = new Map();

function getRoomUsers(roomId) {
  return Array.from(rooms.get(roomId) || []);
}

io.on("connection", (socket) => {
  console.log(`[connect] ${socket.id}`);

  let currentRoom = null;
  let displayName = "Guest";

  socket.on("join-room", ({ roomId, name }) => {
    currentRoom = roomId;
    displayName = (name || "Guest").slice(0, 40);
    socket.data.name = displayName;

    if (!rooms.has(roomId)) rooms.set(roomId, new Set());
    const room = rooms.get(roomId);

    // Tell the new user who is already in the room
    const existingUsers = getRoomUsers(roomId).map((id) => ({
      id,
      name: io.sockets.sockets.get(id)?.data?.name || "Guest",
    }));
    socket.emit("existing-users", existingUsers);

    room.add(socket.id);
    socket.join(roomId);

    // Tell everyone else a new user joined
    socket.to(roomId).emit("user-joined", { id: socket.id, name: displayName });

    console.log(`[join] ${socket.id} (${displayName}) -> room "${roomId}" (${room.size} users)`);
  });

  // --- WebRTC signaling relay (offer / answer / ICE candidates) ---
  // These are just forwarded to the intended peer; the server does not
  // interpret their contents.
  socket.on("signal", ({ to, data }) => {
    io.to(to).emit("signal", { from: socket.id, data });
  });

  // --- Text chat relay ---
  socket.on("chat-message", ({ roomId, message }) => {
    const payload = {
      from: socket.id,
      name: displayName,
      message: String(message).slice(0, 1000),
      time: Date.now(),
    };
    io.to(roomId).emit("chat-message", payload);
  });

  // --- Mute / camera state broadcast (so peers can show icons/UI state) ---
  socket.on("media-state", ({ roomId, audio, video }) => {
    socket.to(roomId).emit("media-state", { from: socket.id, audio, video });
  });

  socket.on("disconnect", () => {
    console.log(`[disconnect] ${socket.id}`);
    if (currentRoom && rooms.has(currentRoom)) {
      rooms.get(currentRoom).delete(socket.id);
      if (rooms.get(currentRoom).size === 0) {
        rooms.delete(currentRoom);
      } else {
        socket.to(currentRoom).emit("user-left", { id: socket.id });
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`Remote Jam signaling server running on http://localhost:${PORT}`);
});
