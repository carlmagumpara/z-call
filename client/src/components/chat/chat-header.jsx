import { IoChatbubbleOutline, IoCloseOutline, IoPeopleOutline } from 'react-icons/io5';
import ConnectionStatus from './connection-status';

function ChatHeader({ roomId, participantCount, status, onClose }) {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-stroke px-3 py-3">
      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-surface-strong text-ink [&>svg]:text-[1.15rem]">
        <IoChatbubbleOutline />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 truncate text-sm font-semibold text-ink">Call chat</h2>
        <p className="m-0 mt-0.5 flex items-center gap-1.5 truncate text-11 text-muted">
          <IoPeopleOutline />
          {participantCount} {participantCount === 1 ? 'person' : 'people'} in this call
          {roomId ? ` · ${roomId}` : ''}
        </p>
      </div>
      <ConnectionStatus status={status} />
      <button
        type="button"
        onClick={onClose}
        aria-label="Close chat"
        title="Close chat"
        className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-10 border border-stroke bg-surface-strong text-lg text-muted transition-colors hover:bg-surface-hover hover:text-ink"
      >
        <IoCloseOutline />
      </button>
    </header>
  );
}

export default ChatHeader;
