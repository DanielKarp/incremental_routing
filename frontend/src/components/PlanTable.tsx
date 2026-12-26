import { MODE_NAMES, legNotes, placeName, rideText } from '../plan/files';
import { modeTotals, planEnd, planStart, shownDurationS } from '../plan/plan';
import type { Leg, Plan, PlanIssue } from '../plan/types';
import { clockDurationS, formatDate, formatDuration, formatTimeOnDay } from '../time';
import { RouteBadge } from './RouteBadge';

interface Props {
  plan: Plan;
  issues: PlanIssue[];
}

const TOTAL_NAMES: Record<Leg['mode'], string> = {
  transit: 'Transit',
  walk: 'Walking',
  bike: 'Cycling',
  wait: 'Waiting',
};

/** The finished trip: every leg with its places and times. Used on screen and in print. */
export function PlanTable({ plan, issues }: Props) {
  const start = planStart(plan);
  const end = planEnd(plan);
  const errors = issues.filter((i) => i.severity === 'error');
  const when = (iso: string) => formatTimeOnDay(iso, start.time);
  return (
    <div className="plan-table">
      <p className="plan-meta">
        <strong>{formatDate(start.time)}</strong> · {when(start.time)} to {when(end.time)} ·{' '}
        {formatDuration(clockDurationS(start.time, end.time))} ·{' '}
        {placeName(start.place)} → {placeName(end.place)}
      </p>
      {/* The trip by kind of leg, each edged in its colour (as in the itinerary). */}
      <ul className="mode-totals" aria-label="Time by kind of leg">
        {modeTotals(plan).map((total) => (
          <li key={total.mode} className={`mode-total mode-${total.mode}`}>
            <span className="mode-total-name">{TOTAL_NAMES[total.mode]}</span>{' '}
            {formatDuration(total.seconds)}
            {total.distanceM !== null && `, ${(total.distanceM / 1000).toFixed(1)} km`}
          </li>
        ))}
      </ul>
      {errors.length > 0 && (
        <p className="issue issue-error">
          This plan has {errors.length} problem{errors.length > 1 ? 's' : ''}:{' '}
          {errors.map((e) => e.message).join('; ')}.
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Mode</th>
            <th>From</th>
            <th>Depart</th>
            <th>To</th>
            <th>Arrive</th>
            <th>Duration</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {plan.legs.map((leg, i) => (
            <tr key={leg.id} className={leg.auto ? 'row-auto' : undefined}>
              <td>{i + 1}</td>
              <td>{MODE_NAMES[leg.mode]}</td>
              <td>{placeName(leg.start.place)}</td>
              <td className="num">{when(leg.start.time)}</td>
              <td>{placeName(leg.end.place)}</td>
              <td className="num">{when(leg.end.time)}</td>
              <td className="num">{formatDuration(shownDurationS(leg))}</td>
              <td>
                {leg.transit && (
                  <>
                    {leg.transit.agency && `${leg.transit.agency} · `}
                    <RouteBadge
                      name={leg.transit.routeName}
                      color={leg.transit.color}
                      textColor={leg.transit.textColor}
                    />{' '}
                    {rideText(leg.transit)}
                    {' · '}
                  </>
                )}
                {legNotes(leg).join(' · ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
