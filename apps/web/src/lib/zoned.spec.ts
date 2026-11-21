import { describe, expect, it } from 'vitest';
import { localDate, localTime, zoneLabel } from './zoned';

describe('zoned times', () => {
  it('shows an instant in the workspace’s own time and day', () => {
    // 08:00 UTC is 09:00 in Lagos (UTC+1, no daylight saving).
    expect(localTime('2026-11-23T08:00:00.000Z', 'Africa/Lagos')).toBe('09:00');
    expect(localDate('2026-11-23T08:00:00.000Z', 'Africa/Lagos')).toBe('2026-11-23');
    // Late UTC evening is already the next day in Lagos.
    expect(localDate('2026-11-23T23:30:00.000Z', 'Africa/Lagos')).toBe('2026-11-24');
  });

  it('names the zone people know', () => {
    expect(zoneLabel('Africa/Lagos')).toBe('Lagos time');
    expect(zoneLabel('UTC')).toBe('UTC');
  });
});
