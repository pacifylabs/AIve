import { describe, expect, it } from 'vitest';
import { dayCounts, matches, monthGrid, monthKey, monthWindow, paginate, shiftMonth, validDay } from './calendar';

describe('months', () => {
  it('uses a real month from the address, else the month of today', () => {
    expect(monthKey('2026-12', '2026-11-20')).toBe('2026-12');
    expect(monthKey('2026-13', '2026-11-20')).toBe('2026-11');
    expect(monthKey(undefined, '2026-11-20')).toBe('2026-11');
  });

  it('moves across year ends in both directions', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });

  it('accepts only days that exist', () => {
    expect(validDay('2026-11-20')).toBe('2026-11-20');
    expect(validDay('2026-02-30')).toBeNull();
    expect(validDay('tomorrow')).toBeNull();
    expect(validDay(undefined)).toBeNull();
  });

  it('asks the API for the month with a day either side', () => {
    expect(monthWindow('2026-11')).toEqual({ from: '2026-10-31T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' });
  });
});

describe('monthGrid', () => {
  it('starts on a Monday and fills every week', () => {
    const grid = monthGrid('2026-11'); // 1 November 2026 is a Sunday
    expect(grid[0]![0]).toEqual({ date: '2026-10-26', inMonth: false });
    expect(grid[0]![6]).toEqual({ date: '2026-11-01', inMonth: true });
    expect(grid).toHaveLength(6);
    expect(grid.every((week) => week.length === 7)).toBe(true);
    expect(grid.flat().filter((cell) => cell.inMonth)).toHaveLength(30);
  });

  it('uses only the weeks a month needs', () => {
    expect(monthGrid('2027-02')).toHaveLength(4); // 1 February 2027 is a Monday and the month has 28 days
    expect(monthGrid('2026-02')).toHaveLength(5); // 1 February 2026 is a Sunday
  });
});

describe('counting and filtering', () => {
  const post = (scheduledFor: string, state: 'scheduled' | 'published' | 'failed' | 'cancelled', network = 'x') => ({
    scheduledFor,
    state,
    account: { network },
  });

  it('counts posts on the day they fall in the workspace time zone', () => {
    const counts = dayCounts(
      [
        post('2026-11-20T08:00:00Z', 'scheduled'),
        post('2026-11-20T09:00:00Z', 'failed'),
        post('2026-11-20T23:30:00Z', 'published'), // already the 21st in Lagos
      ],
      'Africa/Lagos',
    );
    expect(counts.get('2026-11-20')).toEqual({ total: 2, scheduled: 1, published: 0, failed: 1 });
    expect(counts.get('2026-11-21')).toEqual({ total: 1, scheduled: 0, published: 1, failed: 0 });
  });

  it('filters by state and network', () => {
    const p = post('2026-11-20T08:00:00Z', 'scheduled', 'discord');
    expect(matches(p, { state: 'all', network: null })).toBe(true);
    expect(matches(p, { state: 'scheduled', network: 'discord' })).toBe(true);
    expect(matches(p, { state: 'published', network: null })).toBe(false);
    expect(matches(p, { state: 'all', network: 'x' })).toBe(false);
  });
});

describe('paginate', () => {
  const items = Array.from({ length: 13 }, (_, index) => index + 1);

  it('slices a page and says how many there are', () => {
    expect(paginate(items, 2, 6)).toEqual({ items: [7, 8, 9, 10, 11, 12], page: 2, pages: 3, total: 13 });
  });

  it('keeps a page number inside the range and copes with nothing', () => {
    expect(paginate(items, 99, 6).items).toEqual([13]);
    expect(paginate(items, -4, 6).page).toBe(1);
    expect(paginate([], 1, 6)).toEqual({ items: [], page: 1, pages: 1, total: 0 });
  });
});
