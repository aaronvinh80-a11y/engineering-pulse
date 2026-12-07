// Mocked: pure functions, no network.
import { describe, expect, it } from 'vitest';
import { deltaView, formatHours, formatPercent, shortDay } from './format';

describe('deltaView', () => {
  it('shows the relative change and marks a rise as good when up is better', () => {
    expect(deltaView(12, 10, 20, 'up')).toEqual({ text: '+20.0%', tone: 'good', arrow: '▲' });
  });

  it('marks a rise as bad when down is better (e.g. cycle time)', () => {
    expect(deltaView(30, 20, 50, 'down', ' h')).toEqual({
      text: '+50.0%',
      tone: 'bad',
      arrow: '▲',
    });
    expect(deltaView(15, 20, -25, 'down', ' h')).toEqual({
      text: '−25.0%',
      tone: 'good',
      arrow: '▼',
    });
  });

  it('falls back to the absolute change when the previous value is zero', () => {
    expect(deltaView(3, 0, null, 'up')).toEqual({ text: '+3', tone: 'good', arrow: '▲' });
    expect(deltaView(2.5, 0, null, 'down', ' h')).toEqual({
      text: '+2.5 h',
      tone: 'bad',
      arrow: '▲',
    });
  });

  it('is neutral for no change or a metric without a better direction', () => {
    expect(deltaView(5, 5, 0, 'up')).toEqual({ text: '±0.0%', tone: 'neutral', arrow: '' });
    expect(deltaView(7, 5, 40, 'neither')?.tone).toBe('neutral');
  });

  it('has no delta when either period has nothing to measure', () => {
    expect(deltaView(null, 5, null, 'up')).toBeNull();
    expect(deltaView(5, null, null, 'up')).toBeNull();
  });
});

describe('formatters', () => {
  it('shows a dash for null rather than zero', () => {
    expect(formatHours(null)).toBe('—');
    expect(formatPercent(null)).toBe('—');
    expect(formatHours(12.345)).toBe('12.3 h');
    expect(formatPercent(0.256)).toBe('25.6%');
  });

  it('formats days in UTC', () => {
    expect(shortDay('2026-11-09')).toBe('Nov 9');
  });
});
