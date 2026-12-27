import { useEffect, useRef, useState } from 'react';
import { PLAUSIBLE_YEARS, isPlausibleInput } from '../time';

interface Props {
  timeInput: string;
  onTime: (value: string) => void;
  /** Close this and choose the place by clicking the map (a banner over it says so). */
  onChooseOnMap: () => void;
  /** Start where you are; absent when the browser can't tell. */
  onUseLocation?: () => void;
  /** Waiting for the browser to say where you are. */
  locating?: boolean;
  /** Set the date and time to now. */
  onNow: () => void;
  onOpenPlan: () => void;
  /** What Undo would undo ("Undo clear plan"), when the start was just cleared. */
  undoText?: string | null;
  onUndo?: () => void;
  /** Something to say about what went wrong, such as a plan file that couldn't be opened. */
  message?: string | null;
}

/**
 * Before there's a start point (a first visit, or after clearing the start): where and when the
 * trip starts, before the rest of the app. The time is set here (Now for the current minute);
 * the place is chosen on the map, or is where you are. Escape goes to the map too, as there's
 * nothing else to do without a start.
 */
export function StartPrompt(props: Props) {
  const { timeInput, onTime, onChooseOnMap } = props;
  const choose = useRef<HTMLButtonElement>(null);
  // While you type a year it's out of range for a moment, so that's only said once you leave.
  const [typing, setTyping] = useState(false);
  const plausible = isPlausibleInput(timeInput);

  useEffect(() => {
    choose.current?.focus();
  }, []);

  return (
    <div className="dialog-backdrop">
      <div
        className="dialog start-prompt"
        role="dialog"
        aria-modal="true"
        aria-labelledby="start-prompt-title"
        aria-describedby="start-prompt-text"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !plausible) return;
          e.preventDefault();
          onChooseOnMap();
        }}
      >
        <h2 id="start-prompt-title">Select start date, time, and location</h2>
        <p id="start-prompt-text" className="muted">
          A trip is planned one leg at a time from a point in place and time. It can be where you
          set off, where you need to be, or anywhere in between.
        </p>
        {props.message && (
          <p className="error" role="alert">
            {props.message}
          </p>
        )}
        <div className="row align-end">
          <label className="field grow">
            Date and Time
            <input
              type="datetime-local"
              value={timeInput}
              onChange={(e) => onTime(e.target.value)}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
            />
          </label>
          <button type="button" className="secondary" onClick={props.onNow}>
            Now
          </button>
        </div>
        {!typing && timeInput && !plausible && (
          <p className="hint">Choose a date within {PLAUSIBLE_YEARS} years of today.</p>
        )}
        <div className="row wrap align-center">
          <button ref={choose} type="button" disabled={!plausible} onClick={onChooseOnMap}>
            Choose location on the map
          </button>
          {props.onUseLocation && (
            <button
              type="button"
              className="secondary"
              disabled={!plausible || props.locating}
              onClick={props.onUseLocation}
            >
              {props.locating ? 'Finding you…' : 'Use my location'}
            </button>
          )}
          <span className="muted">
            or{' '}
            <button type="button" className="link" onClick={props.onOpenPlan}>
              open a saved plan…
            </button>
          </span>
        </div>
        {props.undoText && props.onUndo && (
          <button
            type="button"
            className="secondary neutral start-prompt-undo"
            onClick={props.onUndo}
          >
            {props.undoText}
          </button>
        )}
      </div>
    </div>
  );
}
