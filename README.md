# z-call

Peer-to-peer video/audio calls with a mesh WebRTC topology. The client is a Vite/React SPA; the whole realtime backend is **one server** (`api/socket-io.js`).

## Architecture

- **One Vercel project, one Function.** `api/socket-io.js` exports an `http.Server` with Socket.IO attached. Vercel's Fluid Compute accepts the WebSocket upgrade directly.
- **WebSocket transport only.** HTTP long-polling does not work on serverless functions, so the client is configured with `transports: ['websocket']` and connects on `/api/socket-io` — the exact path of the one Function.
- **Same origin.** The client connects to the deployment that served it — no hardcoded backend URL, no separate client/server deployments.
- The built SPA is served from `client/dist` by Vercel's CDN, with a catch-all rewrite to `index.html` for `/r/:room_id`.
- No Redis, no adapter, no second server.
- The server calls `listen()` only when not running on Vercel (`process.env.VERCEL`); on Vercel the exported server is driven directly by the platform. Calling `listen()` there breaks upgrades.

## Chat (ephemeral, in-call only)

Chat lives **inside the video call only**. Open the **Chat** button in a call header to show the slide-over drawer. There is one conversation per call: everyone currently in the room sees the same messages and **anyone in the call can send** — no login, no recipient to select, no standalone chat page or top-level navigation entry.

The drawer uses the existing shared Socket.IO connection and the generated `user_id` / `username` from the presence context. Messages are broadcast to the Socket.IO room for that call and held **only in React state**. There is no database, no history endpoint, no `localStorage` copy, and no offline queue: refresh, leaving the call, or closing the drawer discards everything. Messages sent by someone in a different room are never delivered here.

### Events

| Event | Direction | Payload | Purpose |
| --- | --- | --- | --- |
| `user_online` | client → server | `{ user_id, username }` | Register identity (existing presence event) |
| `join` / `leave` | client → server | `{ room_id, user_id, username }` | Join / leave the call room (existing events) |
| `chat:message` | client → server | `{ room_id, text }` | Send a message to everyone in the call |
| `chat:message` | server → client | `{ id, room_id, from, username, text, created_at }` | Deliver to every socket in that room, including the sender |
| `chat:typing` | client → server | `{ room_id, typing }` | Start / stop typing |
| `chat:typing` | server → client | `{ user_id, username, typing }` | Typing state of another participant |

The server derives the sender from the socket that joined the call, never from a client payload, and rejects messages from sockets that are not in the room, empty text, and messages over 4000 characters. Nothing is persisted on either side; listeners are removed when the drawer closes or the call route unmounts.

## Deploy to Vercel

Import the repo at [vercel.com/new](https://vercel.com/new) (or run `vercel` in this directory). Settings are already in `vercel.json`:

| Setting | Value |
| --- | --- |
| Framework Preset | Other |
| Build Command | `npm --prefix client ci && npm --prefix client run build` |
| Output Directory | `client/dist` |
| Install Command | `npm install` (root) |
| Node.js version | 22 or newer |

Set these environment variables in the Vercel project if needed:

- `VITE_STUN_URL` — default `stun:stun.l.google.com:19302`
- `VITE_TURN_URL`, `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL` — your own TURN server; public demo TURN servers are unreliable
- `VITE_SERVER_URL` / `VITE_SOCKET_PATH` — only if the socket server is on a different origin/path (`VITE_SOCKET_PATH` defaults to `/api/socket-io`, matching the Function path)
- `CORS_ORIGIN` — only if clients connect from another origin

`maxDuration` for the function is 300s in `vercel.json`. On Pro/Enterprise you can raise it (calls are dropped when a connection reaches the limit; the client reconnects and rejoins automatically).

## Local development

Two terminals from the repo root:

```bash
npm install
npm run server          # socket server on http://localhost:4000
```

```bash
npm --prefix client install
npm run dev:client      # Vite on http://localhost:5173
```

Vite proxies `/api/socket-io` to the local server, so the client uses the same socket path in dev and production. `npm run build` builds the client exactly as Vercel does. `npm start` runs just the socket server. Use this two-terminal flow rather than `vercel dev` for websocket work — some Vercel CLI versions cannot proxy upgrades locally.

To try chat, open the same room link (for example `http://localhost:5173/r/test-room`) in two different browser profiles (or one normal and one incognito window) — each gets its own generated identity. Join the call in both, open **Chat** in either header, and send a message: it appears for everyone in that call. Open a different room link in a third window to confirm messages do not cross rooms. Close and reopen the drawer, or reload a tab, to confirm nothing is restored.

No extra environment variables or scripts are required for chat: it shares the existing socket path and the single Function. `VITE_SERVER_URL` / `VITE_SOCKET_PATH` / `CORS_ORIGIN` from the table above still apply if you split the deployment.

## Notes / limitations

- Presence and rooms are held in memory in the single function instance. Vercel may create more than one instance under load or after a deploy, so state is **not** shared across instances. This is intentional ("single server only"); add the Redis adapter if you later need multi-instance consistency.
- `settings.txt` is leftover Render configuration and is not used by the Vercel deployment.
- There is no authentication or message persistence. Room IDs are capabilities — treat links as private. The identity is a generated id/name kept in per-tab session storage (so two tabs in one browser are two participants); anyone with the room link can chat there, and messages themselves are never stored anywhere.
- Because chat state is per server instance, two clients connected to different Vercel instances will not see each other. This is intentional for the single-server design; a Redis adapter would be needed for multi-instance presence.
