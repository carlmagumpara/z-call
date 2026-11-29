import { useState, useEffect, useRef, useCallback } from 'react';
import { socket } from '@/shared/socket';
import { usePresence } from './presence';
import { ChatContext } from './chat-context';

const MESSAGE_LIMIT = 200;
const TYPING_TIMEOUT = 1500;
const TYPING_STALE_TIMEOUT = 3000;

/**
 * Owns the shared socket's in-call chat events. Chat is scoped to one call
 * room and lives only in React state: no localStorage, no history request,
 * nothing survives closing the drawer, leaving the call, or a refresh.
 * Every participant in the room can send — there is no recipient to pick and
 * no login beyond the generated presence identity.
 */
function ChatProvider({ roomId, children }) {
  const { user_id, username } = usePresence();
  const [messages, setMessages] = useState([]);
  const [typingUsers, setTypingUsers] = useState({});
  const [unreadCount, setUnreadCount] = useState(0);
  const [status, setStatus] = useState(socket.connected ? 'connected' : 'reconnecting');

  // Socket handlers live for as long as the call route is mounted, so they
  // read the current identity, room and open state from refs, not stale state.
  const identityRef = useRef({ user_id, username });
  const roomRef = useRef(roomId);
  const openRef = useRef(false);
  const typingActiveRef = useRef(false);
  const typingTimerRef = useRef(null);
  const staleTypingTimersRef = useRef({});
  identityRef.current = { user_id, username };
  roomRef.current = roomId;

  const announce = useCallback(() => {
    const { user_id: id, username: name } = identityRef.current;
    if (!id) return;
    // PresenceProvider does this too; repeating it is harmless and guarantees
    // the server knows who we are even if this effect runs first.
    socket.emit('user_online', { user_id: id, username: name });
  }, []);

  const stopTyping = useCallback(() => {
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = null;
    if (!typingActiveRef.current) return;
    typingActiveRef.current = false;
    if (socket.connected) {
      socket.emit('chat:typing', { room_id: roomRef.current, typing: false });
    }
  }, []);

  const clearMessages = useCallback(() => {
    stopTyping();
    setMessages([]);
    setTypingUsers({});
    setUnreadCount(0);
    Object.values(staleTypingTimersRef.current).forEach(clearTimeout);
    staleTypingTimersRef.current = {};
  }, [stopTyping]);

  useEffect(() => {
    const onConnect = () => {
      setStatus('connected');
      announce();
    };
    const onDisconnect = () => {
      setStatus('reconnecting');
      typingActiveRef.current = false;
      setTypingUsers({});
    };
    const onConnectionProblem = () => setStatus('reconnecting');

    const onChatMessage = (message) => {
      if (!message || typeof message !== 'object') return;
      if (message.room_id !== roomRef.current) return;
      if (!message.id || typeof message.text !== 'string') return;

      setMessages((previous) =>
        previous.some((item) => item.id === message.id)
          ? previous
          : [...previous, message].slice(-MESSAGE_LIMIT)
      );
      if (!openRef.current && message.from !== identityRef.current.user_id) {
        setUnreadCount((count) => count + 1);
      }
    };

    const onChatTyping = ({ user_id: id, username: name, typing } = {}) => {
      const me = identityRef.current.user_id;
      if (!id || id === me) return;

      clearTimeout(staleTypingTimersRef.current[id]);
      if (!typing) {
        setTypingUsers((previous) => {
          if (!(id in previous)) return previous;
          const next = { ...previous };
          delete next[id];
          return next;
        });
        return;
      }

      setTypingUsers((previous) => ({ ...previous, [id]: name || 'Guest' }));
      // A missed `typing:false` (e.g. the peer drops offline) must not leave
      // the indicator on forever.
      staleTypingTimersRef.current[id] = setTimeout(() => {
        setTypingUsers((previous) => {
          const next = { ...previous };
          delete next[id];
          return next;
        });
      }, TYPING_STALE_TIMEOUT);
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectionProblem);
    socket.on('reconnect_attempt', onConnectionProblem);
    socket.on('chat:message', onChatMessage);
    socket.on('chat:typing', onChatTyping);

    announce();

    return () => {
      stopTyping();
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectionProblem);
      socket.off('reconnect_attempt', onConnectionProblem);
      socket.off('chat:message', onChatMessage);
      socket.off('chat:typing', onChatTyping);
      Object.values(staleTypingTimersRef.current).forEach(clearTimeout);
      staleTypingTimersRef.current = {};
    };
  }, [announce, stopTyping]);

  // The route component can be reused when navigating between room links, so
  // make sure no message from the previous call survives the switch.
  useEffect(() => {
    clearMessages();
  }, [roomId, clearMessages]);

  const setOpen = useCallback((open) => {
    openRef.current = open;
    if (open) setUnreadCount(0);
  }, []);

  const notifyTyping = useCallback((isTyping) => {
    if (!roomRef.current || !socket.connected) return;

    if (isTyping) {
      if (!typingActiveRef.current) {
        typingActiveRef.current = true;
        socket.emit('chat:typing', { room_id: roomRef.current, typing: true });
      }
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => {
        typingActiveRef.current = false;
        typingTimerRef.current = null;
        if (socket.connected) {
          socket.emit('chat:typing', { room_id: roomRef.current, typing: false });
        }
      }, TYPING_TIMEOUT);
      return;
    }

    stopTyping();
  }, [stopTyping]);

  const sendMessage = useCallback((text) => {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!roomRef.current || !body || !socket.connected) return false;
    socket.emit('chat:message', { room_id: roomRef.current, text: body });
    stopTyping();
    return true;
  }, [stopTyping]);

  const typingNames = Object.values(typingUsers);
  const isConnected = status === 'connected';

  return (
    <ChatContext.Provider value={{
      messages,
      typingNames,
      unreadCount,
      status,
      isConnected,
      setOpen,
      clearMessages,
      sendMessage,
      notifyTyping,
    }}>
      {children}
    </ChatContext.Provider>
  );
}

export default ChatProvider;
