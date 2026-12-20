import { describe, expect, it } from 'vitest';
import { fade, isPale } from './color';

describe('fade', () => {
  it('takes a route colour part of the way to white', () => {
    expect(fade('FF9933', 0)).toBe('#ff9933');
    expect(fade('FF9933', 1)).toBe('#ffffff');
    expect(fade('000000', 0.5)).toBe('#808080');
  });

  it('fades grey for a missing or malformed colour', () => {
    expect(fade(null, 0)).toBe('#4b5563');
    expect(fade('FFF', 0)).toBe('#4b5563');
  });
});

describe('isPale', () => {
  it('picks out route colours too light for the map by themselves', () => {
    expect(isPale('FFFF33')).toBe(true); // BART yellow
    expect(isPale('dcddde')).toBe(true); // Caltrain local
    expect(isPale('0099CC')).toBe(false); // BART blue
    expect(isPale('E31837')).toBe(false);
    expect(isPale('FAA61A')).toBe(false); // orange is dark enough
  });

  it('treats a missing or malformed colour as the default, which is dark', () => {
    expect(isPale(null)).toBe(false);
    expect(isPale(undefined)).toBe(false);
    expect(isPale('FFF')).toBe(false);
  });
});
