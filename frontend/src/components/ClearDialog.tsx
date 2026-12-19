import { useEffect, useRef } from 'react';

interface Props {
  /** How many legs go. */
  legs: number;
  /** The start, as the trip's first line says it: "East San Jose, Tue Dec 1, 7:10 AM". */
  start: string;
  /** Clear the legs, and the start's place and time too if `start` is true. */
  onClear: (start: boolean) => void;
  onCancel: () => void;
}

/**
 * Clear plan asks whether to clear the start too. Keeping it plans again from the same place and
 * time; clearing it starts over, from the start dialog. Undo brings back either.
 */
export function ClearDialog({ legs, start, onClear, onCancel }: Props) {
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
        aria-describedby="clear-text"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          onCancel();
        }}
      >
        <h2 id="clear-title">Clear the plan?</h2>
        <p id="clear-text">
          Its {legs === 1 ? 'leg goes' : `${legs} legs go`}, and Undo brings{' '}
          {legs === 1 ? 'it' : 'them'} back. Clear where and when it starts too ({start})?
        </p>
        <div className="row wrap">
          <button type="button" className="secondary danger" onClick={() => onClear(false)}>
            Clear the legs
          </button>
          <button type="button" className="secondary danger" onClick={() => onClear(true)}>
            Clear legs and start
          </button>
          <button ref={cancel} type="button" className="secondary neutral" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
