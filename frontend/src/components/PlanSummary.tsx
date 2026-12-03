import { useEffect, useRef } from 'react';
import { downloadText } from '../download';
import { planFileName, planToCsv, planToIcs, planToJson } from '../plan/files';
import type { Plan, PlanIssue } from '../plan/types';
import { PlanTable } from './PlanTable';

interface Props {
  plan: Plan;
  issues: PlanIssue[];
  /** A picture of the map fitted to the plan; undefined while it's being made. */
  mapImage: string | null | undefined;
  onClose: () => void;
}

/** Full-width view of the finished trip, with printing and exports. */
export function PlanSummary({ plan, issues, mapImage, onClose }: Props) {
  const closeButton = useRef<HTMLButtonElement>(null);

  // Focus Close while the summary is open, and give focus back to whatever opened it after.
  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    // Not when Escape has just closed a menu on the map (see MapView): one key, one thing.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="summary-backdrop" onClick={onClose}>
      <div
        className="summary"
        role="dialog"
        aria-modal="true"
        aria-labelledby="summary-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="summary-header">
          <h2 id="summary-title">Trip summary</h2>
          <button ref={closeButton} type="button" className="secondary neutral" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="row wrap">
          <button type="button" onClick={() => window.print()}>
            Print
          </button>
          <button
            type="button"
            className="secondary"
            title="Spreadsheet: one row per leg"
            onClick={() => downloadText(planFileName(plan, 'csv'), planToCsv(plan), 'text/csv')}
          >
            Download CSV
          </button>
          <button
            type="button"
            className="secondary"
            title="Calendar file: one event per leg"
            onClick={() =>
              downloadText(planFileName(plan, 'ics'), planToIcs(plan), 'text/calendar')
            }
          >
            Add to calendar (.ics)
          </button>
          <button
            type="button"
            className="secondary"
            title="Save the plan to load it again later"
            onClick={() =>
              downloadText(planFileName(plan, 'json'), planToJson(plan), 'application/json')
            }
          >
            Save plan (.json)
          </button>
        </div>
        {mapImage === undefined && <p className="muted">Drawing the map…</p>}
        {mapImage && <img className="plan-map" src={mapImage} alt="Map of the whole trip" />}
        <PlanTable plan={plan} issues={issues} />
      </div>
    </div>
  );
}
