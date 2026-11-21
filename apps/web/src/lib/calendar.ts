/** The calendar's decisions, free of React so they can be tested: which month, which days, what counts, which page. */
import { localDate } from './zoned';

export type PostState = 'scheduled' | 'published' | 'failed' | 'cancelled';
export type StateFilter = 'all' | PostState;

export const STATE_FILTERS: [StateFilter, string][] = [
  ['all', 'All'],
  ['scheduled', 'Scheduled'],
  ['published', 'Published'],
  ['failed', 'Needs you'],
  ['cancelled', 'Cancelled'],
];

export interface CalendarPost {
  scheduledFor: string;
  state: PostState;
  account: { network: string } | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The month to show: the one asked for if it is a real month, else the month `today` (YYYY-MM-DD) falls in. */
export function monthKey(param: string | undefined, today: string): string {
  return param && MONTH.test(param) ? param : today.slice(0, 7);
}

export function shiftMonth(key: string, delta: number): string {
  const [year, month] = key.split('-').map(Number) as [number, number];
  const moved = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${moved.getUTCFullYear()}-${pad(moved.getUTCMonth() + 1)}`;
}

/** A day that really exists, or null: an address can say anything. */
export function validDay(param: string | undefined): string | null {
  if (!param || !DAY.test(param)) return null;
  const date = new Date(`${param}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== param ? null : param;
}

/** Weeks of days for a month, Monday first, padded with the neighbouring months' days so every row is full. */
export function monthGrid(key: string): { date: string; inMonth: boolean }[][] {
  const [year, month] = key.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const total = Math.ceil((lead + new Date(Date.UTC(year, month, 0)).getUTCDate()) / 7) * 7;
  const cells = Array.from({ length: total }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, 1 - lead + index));
    return { date: date.toISOString().slice(0, 10), inMonth: date.getUTCMonth() === month - 1 };
  });
  return Array.from({ length: total / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** The span to ask the API for: the month plus a day either side, so a time zone never cuts a day short. */
export function monthWindow(key: string): { from: string; to: string } {
  const [year, month] = key.split('-').map(Number) as [number, number];
  return {
    from: new Date(Date.UTC(year, month - 1, 1) - 86_400_000).toISOString(),
    to: new Date(Date.UTC(year, month, 1) + 86_400_000).toISOString(),
  };
}

export function matches(post: CalendarPost, filters: { state: StateFilter; network: string | null }): boolean {
  return (
    (filters.state === 'all' || post.state === filters.state) &&
    (!filters.network || post.account?.network === filters.network)
  );
}

export interface DayCount {
  total: number;
  scheduled: number;
  published: number;
  failed: number;
}

/** How many posts fall on each day in the workspace's time zone, split by what a person needs to notice. */
export function dayCounts(posts: CalendarPost[], timeZone: string): Map<string, DayCount> {
  const counts = new Map<string, DayCount>();
  for (const post of posts) {
    const key = localDate(post.scheduledFor, timeZone);
    const count = counts.get(key) ?? { total: 0, scheduled: 0, published: 0, failed: 0 };
    count.total += 1;
    if (post.state === 'scheduled') count.scheduled += 1;
    if (post.state === 'published') count.published += 1;
    if (post.state === 'failed') count.failed += 1;
    counts.set(key, count);
  }
  return counts;
}

export function paginate<T>(items: T[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { items: items.slice((current - 1) * size, current * size), page: current, pages, total: items.length };
}
