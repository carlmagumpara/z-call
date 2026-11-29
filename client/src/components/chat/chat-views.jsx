import { usePresence } from '@/contexts/presence';
import { useRoom } from '@/pages/call/room-context';
import { useChat } from '@/hooks/use-chat';
import ChatHeader from './chat-header';
import MessageList from './message-list';
import MessageComposer from './message-composer';

/** One conversation shared by everyone currently in the call. */
export function ChatRoom({ onClose }) {
  const { user_id } = usePresence();
  const { roomId, users } = useRoom();
  const {
    messages,
    typingNames,
    status,
    isConnected,
    sendMessage,
    notifyTyping,
  } = useChat();

  return (
    <>
      <ChatHeader
        roomId={roomId}
        participantCount={users.length}
        status={status}
        onClose={onClose}
      />
      <MessageList
        messages={messages}
        currentUserId={user_id}
        typingNames={typingNames}
      />
      <MessageComposer
        onSend={sendMessage}
        onTyping={notifyTyping}
        disabled={!isConnected}
        placeholder="Message everyone in this call…"
      />
    </>
  );
}

export default ChatRoom;
