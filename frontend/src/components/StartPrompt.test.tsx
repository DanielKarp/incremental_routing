import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ClearDialog } from './ClearDialog';
import { StartPrompt } from './StartPrompt';

const nothing = () => {};

describe('the start dialog', () => {
  const render = (
    timeInput: string,
    undoText: string | null = null,
    message?: string,
    location: { onUseLocation?: () => void; locating?: boolean } = {},
  ) =>
    renderToStaticMarkup(
      <StartPrompt
        timeInput={timeInput}
        onTime={nothing}
        onChooseOnMap={nothing}
        onNow={nothing}
        {...location}
        onOpenPlan={nothing}
        undoText={undoText}
        onUndo={nothing}
        message={message ?? null}
      />,
    );

  it('asks for the date, time and place, the place to choose on the map', () => {
    const html = render('2026-12-19T10:30');
    expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="start-prompt-title"');
    expect(html).toContain(
      '<h2 id="start-prompt-title">Select start date, time, and location</h2>',
    );
    expect(html).toContain('<input type="datetime-local" value="2026-12-19T10:30"/>');
    expect(html).toContain('Date and Time<input type="datetime-local"');
    expect(html).toContain('<button type="button">Choose location on the map</button>');
    expect(html).toContain('open a saved plan…');
    expect(html).not.toContain('Undo');
  });

  it('offers the current time, and your location where the browser can tell it', () => {
    const html = render('2026-12-19T10:30');
    expect(html).toContain('<button type="button" class="secondary">Now</button>');
    expect(html).not.toContain('Use my location');
    const located = render('2026-12-19T10:30', null, undefined, { onUseLocation: nothing });
    expect(located).toContain('<button type="button" class="secondary">Use my location</button>');
    const finding = render('2026-12-19T10:30', null, undefined, {
      onUseLocation: nothing,
      locating: true,
    });
    expect(finding).toContain('disabled="">Finding you…</button>');
    const far = render('1926-12-19T10:30', null, undefined, { onUseLocation: nothing });
    expect(far).toContain('disabled="">Use my location</button>');
  });

  it("won't go on to the map with a time far from today, and says why", () => {
    const html = render('1926-12-19T10:30');
    expect(html).toContain('disabled="">Choose location on the map</button>');
    expect(html).toContain('Choose a date within');
  });

  it('offers Undo after the start was cleared, and says why a plan file failed', () => {
    const html = render('2026-12-19T10:30', 'Undo clear plan', 'That file is not JSON.');
    expect(html).toContain('>Undo clear plan</button>');
    expect(html).toContain('<p class="error" role="alert">That file is not JSON.</p>');
  });
});

describe("Clear plan's question", () => {
  const html = renderToStaticMarkup(<ClearDialog onClear={nothing} onCancel={nothing} />);

  it('asks whether to reset the start too: Yes, No or Cancel', () => {
    expect(html).toContain('role="alertdialog" aria-modal="true" aria-labelledby="clear-title"');
    expect(html).toContain(
      '<h2 id="clear-title">Also reset the start date, time, and location?</h2>',
    );
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual(['Yes', 'No', 'Cancel']);
  });
});
