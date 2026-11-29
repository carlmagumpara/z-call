/** Shell for the in-call chat drawer. */
function ChatLayout({ children, className = '' }) {
  return (
    <div className={`flex flex-col overflow-hidden rounded-2xl border border-stroke bg-surface backdrop-blur-14 ${className}`}>
      {children}
    </div>
  );
}

export default ChatLayout;
