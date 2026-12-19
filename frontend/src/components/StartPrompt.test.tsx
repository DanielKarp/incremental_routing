import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ClearDialog } from './ClearDialog';
import { StartPrompt } from './StartPrompt';

const nothing = () => {};

describe('the start dialog', () => {
  const render = (timeInput: string, undoText: string | null = null, message?: string) =>
    renderToStaticMarkup(
      <StartPrompt
        timeInput={timeInput}
        onTime={nothing}
        onChooseOnMap={nothing}
        onOpenPlan={nothing}
        undoText={undoText}
        onUndo={nothing}
        message={message ?? null}
      />,
    );

  it('asks where and when, with the time to set and the place to choose on the map', () => {
    const html = render('2026-12-19T10:30');
    expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="start-prompt-title"');
    expect(html).toContain('<h2 id="start-prompt-title">Where and when do you start?</h2>');
    expect(html).toContain('<input type="datetime-local" value="2026-12-19T10:30"/>');
    expect(html).toContain('<button type="button">Choose the place on the map</button>');
    expect(html).toContain('open a saved plan…');
    expect(html).not.toContain('Undo');
  });

  it("won't go on to the map with a time far from today, and says why", () => {
    const html = render('1926-12-19T10:30');
    expect(html).toContain('disabled="">Choose the place on the map</button>');
    expect(html).toContain('Choose a date within');
  });

  it('offers Undo after the start was cleared, and says why a plan file failed', () => {
    const html = render('2026-12-19T10:30', 'Undo clear plan', 'That file is not JSON.');
    expect(html).toContain('>Undo clear plan</button>');
    expect(html).toContain('<p class="error" role="alert">That file is not JSON.</p>');
  });
});

describe("Clear plan's question", () => {
  const render = (legs: number) =>
    renderToStaticMarkup(
      <ClearDialog
        legs={legs}
        start="Union Square, Tue Dec 1, 9:00 AM"
        onClear={nothing}
        onCancel={nothing}
      />,
    );

  it('asks whether to clear the start too, naming it, with Cancel', () => {
    const html = render(4);
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('Its 4 legs go, and Undo brings them back.');
    expect(html).toContain('Clear where and when it starts too (Union Square, Tue Dec 1,');
    expect(html).toContain('>Clear the legs</button>');
    expect(html).toContain('>Clear legs and start</button>');
    expect(html).toContain('>Cancel</button>');
  });

  it('speaks of one leg as one', () => {
    expect(render(1)).toContain('Its leg goes, and Undo brings it back.');
  });
});
