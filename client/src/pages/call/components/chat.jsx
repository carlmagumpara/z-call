import { useEffect } from 'react';
import { useChat } from '@/hooks/use-chat';
import ChatLayout from '@/components/chat/chat-layout';
import ChatRoom from '@/components/chat/chat-views';

/** In-call drawer: one ephemeral chat shared by everyone in this call. */
function ChatPanel({ open, onClose }) {
  const { setOpen, clearMessages } = useChat();

  useEffect(() => {
    setOpen(open);
    if (!open) return undefined;

    // Closing the drawer ends the chat session: messages are never restored.
    return () => {
      clearMessages();
      setOpen(false);
    };
  }, [open, setOpen, clearMessages]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[55] flex justify-end bg-surface-overlay p-3 backdrop-blur-sm max-[760px]:p-0"
      role="dialog"
      aria-modal="true"
      aria-label="Call chat"
    >
      <ChatLayout className="h-full w-full max-w-[720px] shadow-prejoin-card">
        <ChatRoom onClose={onClose} />
      </ChatLayout>
    </div>
  );
}

export default ChatPanel;
