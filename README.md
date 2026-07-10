# Remote Jam — Real-Time Video Conferencing with WebRTC

**EC9520 – Advanced Computer and Data Network, Assignment 1**
University of Jaffna, Faculty of Engineering

A peer-to-peer video conferencing web app, framed as a "Remote Music Jam Platform" so musicians in different cities can see, hear, and chat with each other in real time.

---

## 1. Features

- **Peer-to-peer video & audio** between 2+ users via WebRTC (full-mesh topology)
- **Text chat** alongside the call, broadcast to everyone in the room
- **Mute / unmute microphone** and **camera on/off** toggle
- **Screen sharing** (bonus, for sharing a DAW / sheet music / tab)
- **Room codes** — multiple independent jam sessions can run at once
- Responsive layout (works on a laptop and, at a pinch, on mobile)

## 2. Architecture

```
┌────────────┐        WebSocket (Socket.io)        ┌────────────┐
│  Browser A │ ───────────  signaling  ───────────▶ │  Browser B │
│  (Peer A)  │ ◀───────────────────────────────────  │  (Peer B)  │
└─────┬──────┘                                       └─────┬──────┘
      │                                                     │
      │              direct P2P media stream                │
      │        (video + audio + data, via STUN/TURN)         │
      └─────────────────────────────────────────────────────┘

               ┌─────────────────────────┐
               │   Node.js + Express      │
               │   + Socket.io signaling  │
               │   server (server.js)     │
               └─────────────────────────┘
```

**Key design point:** the Node/Socket.io server is a *signaling* server only.
It relays small JSON messages (SDP offers/answers, ICE candidates, room
membership, chat text) between browsers so they can find each other and agree
on connection parameters. Once two browsers have exchanged that metadata,
`RTCPeerConnection` opens a **direct** connection between them, and the actual
video/audio (and, for chat, we route through the server for simplicity —
see §5) flows peer-to-peer without touching the server again. This is what
makes WebRTC efficient: the server does not have to relay megabits of video.

For rooms of more than a handful of people, a full mesh (everyone connects to
everyone) does not scale, because each participant's upload bandwidth is
multiplied by (N-1) peers. Production systems switch to an **SFU** (Selective
Forwarding Unit) media server at that point. That is called out here as a
known limitation, not implemented, since the assignment scope is small
group calls.

### Signaling sequence (per new peer pair)

1. Browser A joins room → server tells A who is already in the room.
2. A creates an `RTCPeerConnection` per existing peer, calls
   `createOffer()`, sets it as its local description, and sends the SDP
   offer to the server, addressed to peer B.
3. Server relays the offer to B.
4. B creates its own `RTCPeerConnection`, sets A's offer as remote
   description, calls `createAnswer()`, and sends the SDP answer back.
5. Both sides exchange ICE candidates as they are discovered
   (`onicecandidate`), relayed the same way.
6. Once ICE negotiation succeeds, media flows directly between A and B.

## 3. Tech stack

| Layer               | Technology                                   |
|---------------------|-----------------------------------------------|
| Real-time media      | WebRTC (`RTCPeerConnection`, `getUserMedia`, `getDisplayMedia`) |
| Signaling transport  | Socket.io (WebSocket, with polling fallback)  |
| Signaling server     | Node.js + Express                             |
| NAT traversal        | Public STUN servers (Google's `stun.l.google.com`) |
| Frontend             | Vanilla HTML/CSS/JavaScript (no framework, to keep the WebRTC logic transparent for the report) |

## 4. Project structure

```
webrtc-jam/
├── server.js          # Express + Socket.io signaling server
├── package.json
├── public/
│   ├── index.html      # Lobby + call screen markup
│   ├── style.css        # Styling
│   └── client.js         # WebRTC peer connection logic, chat, controls
└── README.md
```

## 5. Known limitations & design trade-offs (for the report's "Challenges" section)

- **Mesh topology caps group size.** Fine for 2-6 participants; beyond that,
  bandwidth and CPU cost per client grows linearly. Documented above as the
  reason a real product would need an SFU (e.g., mediasoup, LiveKit, Janus).
- **No TURN server configured.** STUN is enough when both peers can form a
  direct or lightly-NATed connection, which covers most home/campus networks.
  On networks with symmetric NAT or strict corporate firewalls, the
  connection can fail; a TURN relay (e.g., coturn, or a paid TURN service)
  would fix this and is called out as a clear "next step" in the report.
- **Chat is relayed through the server**, not sent over WebRTC `DataChannel`,
  to keep the signaling code simpler to explain and demo. A `DataChannel`
  version is a natural extension (listed as future work).
- **No authentication/persistence.** Rooms are just a shared string; anyone
  with the room code can join. Acceptable for a class demo, not for
  production.
- **In-memory room state** on the server means restarting the server drops
  all rooms. Fine for a single-instance deployment; would need Redis or
  similar to scale to multiple server instances.

## 6. Running locally

```bash
npm install
npm start
# open http://localhost:3000 in two different browser tabs/windows
# (or two devices on the same network, using your machine's LAN IP)
```

To test with a friend/classmate over the internet without deploying, you can
tunnel port 3000 with a tool like `ngrok http 3000` and share the HTTPS URL —
WebRTC's `getUserMedia` requires a secure context (HTTPS or `localhost`).

## 7. Deploying (for the "hosted on GitHub Pages / Vercel / Heroku" deliverable)

GitHub Pages **cannot** run this app as-is because it only serves static
files — it can't run the Node/Socket.io signaling server. Two good free
options that *can* run a Node server:

### Option A — Render.com (free tier, recommended)
1. Push this project to a GitHub repo.
2. On Render: **New → Web Service** → connect the repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Deploy — Render gives you an HTTPS URL, which is required for camera/mic access.

### Option B — Vercel (with a small adaptation)
Vercel's free tier is built for serverless functions, not a persistent
Socket.io server. It's possible with Vercel's WebSocket support in newer
runtimes, but Render/Railway/Fly.io are more natural fits for a stateful
Socket.io process. If Vercel is a hard requirement, mention in the report
that Socket.io was swapped for Vercel's Edge/WebSocket API, or use Vercel
only for a static build of the frontend while the signaling server runs
on Render.

### Option C — Railway / Fly.io (free/low-cost tiers)
Same idea as Render: push to GitHub, connect the repo, `npm start` as the
run command.

> Whichever platform is used, put the deployed HTTPS link in the report and
> in the demo video description — browsers refuse camera/mic access over
> plain HTTP for any host other than `localhost`.

## 8. Suggested project report outline (for the 30-mark documentation criterion)

1. **Introduction** — problem statement, the "remote jam" scenario, objectives.
2. **Architecture** — the diagram and explanation in §2 above, redrawn in your own style.
3. **Implementation details**
   - How `getUserMedia`/`getDisplayMedia` are used.
   - The `RTCPeerConnection` offer/answer/ICE flow (walk through `client.js`).
   - The signaling server's role and message types (walk through `server.js`).
   - Mute/camera toggle implementation (`track.enabled`).
4. **Challenges faced** — NAT traversal, mesh scaling limits, browser
   permission handling, synchronizing UI state across peers. Use §5 above as
   a starting point but write it in first person, from your own testing.
5. **Testing** — describe testing with 2-3 browser tabs, then with 2 real
   devices on different networks (e.g. campus Wi-Fi + mobile hotspot),
   including a screenshot of a successful call.
6. **Deployment** — platform chosen, steps taken, link to the live app.
7. **Conclusion & future work** — TURN server, SFU for larger groups, DataChannel-based chat, recording, reconnection handling.

## 9. Suggested demo video structure (8 minutes, for the 30-mark presentation criterion)

| Time     | Content                                                                 |
|----------|--------------------------------------------------------------------------|
| 0:00–0:45 | Intro: your name, the scenario, what you built                          |
| 0:45–2:00 | Architecture walkthrough using the diagram in §2                        |
| 2:00–5:00 | Live demo: two participants joining a room, video/audio working, chat exchange, mute/unmute, camera toggle, (optional) screen share |
| 5:00–6:30 | Code walkthrough: the offer/answer/ICE exchange in `client.js`, the signaling relay in `server.js` |
| 6:30–7:30 | Challenges faced and how you solved/worked around them                  |
| 7:30–8:00 | Wrap-up, link to the deployed app and GitHub repo                        |
