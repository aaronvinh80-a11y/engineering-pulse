// Mocked: pure functions, no network.
import { describe, expect, it } from 'vitest';
import { presetRange, rangeDays, rangeProblem } from './range';

const NOW = new Date('2026-12-06T15:30:00.000Z');

describe('presetRange', () => {
  it('ends yesterday (UTC) and spans exactly the preset number of days', () => {
    // 28 days ending 2026-12-05: Nov 8 … Dec 5 (23 days in November + 5 in December).
    expect(presetRange(28, NOW)).toEqual({ from: '2026-11-08', to: '2026-12-05' });
    expect(rangeDays(presetRange(28, NOW))).toBe(28);
    expect(presetRange(7, NOW)).toEqual({ from: '2026-11-29', to: '2026-12-05' });
  });

  it('uses the UTC day even just after midnight UTC', () => {
    expect(presetRange(7, new Date('2026-12-06T00:00:01.000Z')).to).toBe('2026-12-05');
  });
});

describe('rangeDays', () => {
  it('counts both ends and crosses a month boundary', () => {
    expect(rangeDays({ from: '2026-11-30', to: '2026-12-01' })).toBe(2);
    expect(rangeDays({ from: '2026-12-01', to: '2026-12-01' })).toBe(1);
  });
});

describe('rangeProblem', () => {
  it('accepts a valid range, including one ending today', () => {
    expect(rangeProblem({ from: '2026-11-01', to: '2026-12-06' }, NOW)).toBeNull();
  });

  it('explains each rule the API enforces', () => {
    expect(rangeProblem({ from: '', to: '2026-12-01' }, NOW)).toBe('Choose both dates.');
    expect(rangeProblem({ from: '2026-12-02', to: '2026-12-01' }, NOW)).toMatch(/after/);
    expect(rangeProblem({ from: '2026-12-01', to: '2026-12-07' }, NOW)).toMatch(/future/);
    // 2026-06-08 … 2026-12-05 is 181 days (23 + 31 + 31 + 30 + 31 + 30 + 5).
    expect(rangeProblem({ from: '2026-06-08', to: '2026-12-05' }, NOW)).toMatch(/\(this is 181\)/);
    expect(rangeProblem({ from: '2026-06-09', to: '2026-12-05' }, NOW)).toBeNull();
  });
});
