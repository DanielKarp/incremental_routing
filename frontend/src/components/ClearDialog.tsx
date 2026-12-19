import { useEffect, useRef } from 'react';

interface Props {
  /** Clear the legs, and the start's place and time too if `start` is true. */
  onClear: (start: boolean) => void;
  onCancel: () => void;
}

/**
 * Clear plan asks whether to reset the start too. Either way the legs go. Keeping the start plans
 * again from the same place and time; resetting it starts over, from the start dialog. Undo
 * brings back either.
 */
export function ClearDialog({ onClear, onCancel }: Props) {
  const cancel = useRef<HTMLButtonElement>(null);

  // Focus on the choice that changes nothing, and back to Clear plan (or wherever) after.
  useEffect(() => {
    const opener = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <div className="dialog-backdrop" onClick={onCancel}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="clear-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          onCancel();
        }}
      >
        <h2 id="clear-title">Also reset the start date, time, and location?</h2>
        <div className="row wrap">
          <button type="button" className="secondary danger" onClick={() => onClear(true)}>
            Yes
          </button>
          <button type="button" className="secondary danger" onClick={() => onClear(false)}>
            No
          </button>
          <button ref={cancel} type="button" className="secondary neutral" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
