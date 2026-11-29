import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

function Modal({ title, open, onClose, children }) {
  const dialogRef = useRef(null);
  // Keep the latest callback without re-running the effect on every render
  // (the inline onClose changes identity when call state updates).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;

    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;

    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onCloseRef.current();
    };

    document.addEventListener('keydown', closeOnEscape);
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  // Render at the document root: the control bar has a backdrop-filter, which
  // would otherwise become the containing block for this fixed overlay and
  // trap the dialog inside the toolbar instead of covering the viewport.
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="w-full max-w-440 rounded-18 border border-stroke-strong bg-[#0e1422] p-6 shadow-prejoin-card outline-none max-[420px]:p-5"
      >
        <div className="mb-5 flex items-center justify-between gap-4">
          <h2 className="m-0 text-lg font-semibold text-ink">{title}</h2>
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent text-2xl leading-none text-muted transition-colors hover:text-ink"
            aria-label="Close"
            onClick={() => onCloseRef.current()}
          >
            ×
          </button>
        </div>

        {children}

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            className="min-h-10 cursor-pointer rounded-10 border border-stroke bg-surface-strong px-5 text-sm font-medium text-ink transition-colors hover:bg-surface-hover"
            onClick={() => onCloseRef.current()}
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default Modal;
