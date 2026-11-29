/**
 * The one and only server for z-call.
 *
 * On Vercel this file is a single Node.js Function. Exporting the http.Server
 * lets Fluid Compute accept WebSocket upgrades directly (no long-polling, no
 * Redis adapter, no separate backend deployment).
 *
 * Locally: `npm run server` runs this same file on PORT (default 4000).
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';

const PORT = Number(process.env.PORT) || 4000;
const SOCKET_PATH = process.env.SOCKET_PATH || '/api/socket-io';
const MAX_MESSAGE_LENGTH = 4000;

const server = createServer();

const io = new Server(server, {
  // The function is mounted at /api/socket-io; Vercel passes that full path
  // through to the handler, so Socket.IO must listen on it.
  path: SOCKET_PATH,
  // Vercel Functions cannot keep HTTP long-polling requests alive.
  transports: ['websocket'],
  cors: {
    // Same-origin by default; override with a comma-separated list if needed.
    origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true,
    methods: ['GET', 'POST'],
  },
  pingInterval: 25_000,
  pingTimeout: 20_000,
});

/** Keep ids/labels bounded so a malicious client cannot grow state forever. */
const clean = (value, max = 100) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

const onlineUsers = new Map();
// Last known media state per socket, so a late joiner learns who is muted
// instead of falling back to the "muted / camera off" defaults.
const roomMediaStatus = new Map();

const publishUsers = () => io.emit('update_users', [...onlineUsers.values()]);

io.on('connection', (socket) => {
  socket.on('user_online', ({ user_id, username } = {}) => {
    const id = clean(user_id);
    if (!id) return;

    // Only the latest socket for an identity stays registered, so a stale tab
    // cannot keep a second copy of the same presence entry alive.
    socket.data.user_id = id;
    socket.data.username = clean(username) || 'Guest';

    onlineUsers.set(id, {
      user_id: id,
      socket_id: socket.id,
      username: socket.data.username,
    });

    publishUsers();
  });

  socket.on('join', ({ room_id, user_id, username } = {}) => {
    const room = clean(room_id);
    if (!room) return;

    // A socket can only be in one call at a time.
    const previousRoom = socket.data.room_id;
    if (previousRoom && previousRoom !== room) {
      stopChatTyping();
      socket.leave(previousRoom);
      socket.to(previousRoom).emit('leaving', { socket_id: socket.id });
      roomMediaStatus.delete(socket.id);
    }

    if (user_id) socket.data.user_id = clean(user_id);
    if (username) socket.data.username = clean(username);
    socket.data.room_id = room;

    socket.join(room);

    socket.to(room).emit('joining', {
      user_id: socket.data.user_id,
      username: socket.data.username,
      socket_id: socket.id,
    });

    const clients = io.sockets.adapter.rooms.get(room);
    const users = clients
      ? [...clients].map((id) => ({
          socket_id: id,
          ...(io.sockets.sockets.get(id)?.data ?? {}),
        }))
      : [];

    // Send the joiner the latest status of everyone already in the room.
    // Live `media-status` events only reach sockets that are connected when
    // they fire, so without this the new peer sees everyone as muted.
    const statuses = {};
    for (const id of clients || []) {
      const entry = roomMediaStatus.get(id);
      if (entry && entry.room === room) statuses[id] = entry.data;
    }
    socket.emit('media-statuses', statuses);

    socket.emit('here', users);
    socket.emit('joined');
  });

  socket.on('leave', ({ room_id } = {}) => {
    const room = clean(room_id) || socket.data.room_id;
    if (!room) return;

    stopChatTyping();
    socket.leave(room);
    socket.to(room).emit('leaving', { socket_id: socket.id });

    if (socket.data.room_id === room) {
      delete socket.data.room_id;
      roomMediaStatus.delete(socket.id);
    }
  });

  socket.on('media-status', ({ room_id, data } = {}) => {
    const room = clean(room_id) || socket.data.room_id;
    if (!room) return;

    roomMediaStatus.set(socket.id, { room, data });
    io.to(room).emit('media-status', { socket_id: socket.id, data });
  });

  // ---- Ephemeral in-call chat --------------------------------------------
  // Chat belongs to the call room, not to a global user directory. Nothing is
  // stored: a message goes to everyone in that room right now and is then
  // forgotten. No login, no recipient selection — anyone in the call can send.

  socket.on('chat:message', ({ room_id, text } = {}) => {
    const room = clean(room_id, 200) || socket.data.room_id;
    // Only a socket that actually joined this call may post to it. Identity
    // comes from the registered socket, never from the payload.
    if (!room || socket.data.room_id !== room || !socket.data.user_id) return;

    const body = typeof text === 'string' ? text.trim() : '';
    if (!body || body.length > MAX_MESSAGE_LENGTH) return;

    const message = {
      id: randomUUID(),
      room_id: room,
      from: socket.data.user_id,
      username: socket.data.username || 'Guest',
      text: body,
      created_at: Date.now(),
    };

    io.to(room).emit('chat:message', message);
  });

  socket.on('chat:typing', ({ room_id, typing } = {}) => {
    const room = clean(room_id, 200) || socket.data.room_id;
    if (!room || socket.data.room_id !== room || !socket.data.user_id) return;

    socket.data.chat_typing_room = typing ? room : undefined;
    socket.to(room).emit('chat:typing', {
      user_id: socket.data.user_id,
      username: socket.data.username || 'Guest',
      typing: Boolean(typing),
    });
  });

  const stopChatTyping = () => {
    const room = socket.data.chat_typing_room;
    if (!room || !socket.data.user_id) return;
    io.to(room).emit('chat:typing', {
      user_id: socket.data.user_id,
      username: socket.data.username || 'Guest',
      typing: false,
    });
    delete socket.data.chat_typing_room;
  };

  // WebRTC signalling: forward only to the intended peer in the same instance.
  const relay = (event) => ({ to, ...rest } = {}) => {
    const target = clean(to);
    if (!target) return;
    socket.to(target).emit(event, { from: socket.id, ...rest });
  };

  socket.on('offer', relay('offer'));
  socket.on('answer', relay('answer'));
  socket.on('ice-candidate', relay('ice-candidate'));

  socket.on('disconnect', () => {
    const id = socket.data.user_id;

    stopChatTyping();

    if (id && onlineUsers.get(id)?.socket_id === socket.id) {
      onlineUsers.delete(id);
      publishUsers();
    }

    const room = socket.data.room_id;
    if (room) socket.to(room).emit('leaving', { socket_id: socket.id });
    roomMediaStatus.delete(socket.id);
  });
});

// On Vercel the exported server is driven by the platform: calling listen()
// there puts the function on the "captured server" path, which breaks HTTP
// handling and upgrades. Locally we bind the port ourselves.
if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`z-call socket server listening on http://localhost:${PORT}`);
  });
}

export default server;
