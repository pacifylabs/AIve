import type { WorkspaceResponse } from '@ai-staff/contracts';
import Link from 'next/link';
import { Icon } from '@/components/app/icons';
import { NetworkIcon } from '@/components/app/network-icon';
import { SectionTabs } from '@/components/app/section-tabs';
import { type Tag, TagPill } from '@/components/app/tag';
import { ViewToggle } from '@/components/app/view-toggle';
import { apiOrRedirect } from '@/lib/api';
import {
  dayCounts,
  matches,
  monthGrid,
  monthKey,
  monthWindow,
  paginate,
  shiftMonth,
  STATE_FILTERS,
  type StateFilter,
  validDay,
} from '@/lib/calendar';
import { NETWORK_LABEL } from '@/lib/staff';
import { localDate, zoneLabel } from '@/lib/zoned';
import { type Post, PostItem } from './post-item';

export const metadata = { title: 'Calendar' };

interface Query {
  month?: string;
  day?: string;
  state?: string;
  network?: string;
  tag?: string;
  view?: string;
  page?: string;
}

const PAGE_SIZE = { grid: 6, list: 10 } as const;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** A link back to this page with some of the query changed. Empty values are dropped so addresses stay short. */
function href(query: Query, change: Partial<Query>): string {
  const merged = { ...query, ...change };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) {
    if (value && !(key === 'state' && value === 'all') && !(key === 'view' && value === 'grid')) params.set(key, value);
  }
  const text = params.toString();
  return text ? `/app/calendar?${text}` : '/app/calendar';
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const workspace = await apiOrRedirect<WorkspaceResponse>('/workspace', '/app/calendar', { workspace: true });
  // Times are planned in the workspace's zone (a 09:00 slot is 09:00 there), so days are counted in it too.
  const timeZone = workspace.ok ? workspace.data.timezone : 'UTC';
  const today = localDate(new Date().toISOString(), timeZone);
  const month = monthKey(query.month, today);
  const { from, to } = monthWindow(month);
  const [posts, tags] = await Promise.all([
    apiOrRedirect<Post[]>(
      `/social/posts?from=${from}&to=${to}${query.tag ? `&tag=${encodeURIComponent(query.tag)}` : ''}`,
      '/app/calendar',
      { workspace: true },
    ),
    apiOrRedirect<Tag[]>('/social/tags', '/app/calendar', { workspace: true }),
  ]);
  if (!posts.ok) return <p className="text-danger">{posts.problem.title}</p>;
  const allTags = tags.ok ? tags.data : [];

  const state = (STATE_FILTERS.some(([key]) => key === query.state) ? query.state : 'all') as StateFilter;
  const network = query.network || null;
  const view = query.view === 'list' ? 'list' : 'grid';
  // The month's posts, in the workspace's days; the filters narrow both the counts and the list.
  const inMonth = posts.data.filter((post) => localDate(post.scheduledFor, timeZone).startsWith(month));
  const networks = [...new Set(inMonth.map((post) => post.account?.network).filter((n): n is string => Boolean(n)))];
  const shown = inMonth.filter((post) => matches(post, { state, network }));
  const counts = dayCounts(shown, timeZone);
  // The chosen day, else today when this is the current month; "whole month" clears it.
  const chosen = validDay(query.day) ?? (query.day === 'all' ? null : month === today.slice(0, 7) ? today : null);
  const wanted = (chosen ? shown.filter((post) => localDate(post.scheduledFor, timeZone) === chosen) : shown).sort(
    (a, b) => a.scheduledFor.localeCompare(b.scheduledFor),
  );
  const pageOf = paginate(wanted, Number(query.page), PAGE_SIZE[view]);
  const q: Query = { ...query, month, day: query.day, view };
  const heading = chosen
    ? new Date(`${chosen}T12:00:00Z`).toLocaleDateString('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      })
    : `All of ${new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`;
  const monthName = new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const chip = (active: boolean) => `chip ${active ? 'border-foreground bg-foreground text-background' : ''}`;

  return (
    <>
      <SectionTabs
        section="content"
        action={
          <Link href="/app/compose" className="btn btn-primary btn-sm">
            New post
          </Link>
        }
      />
      <section className="space-y-6">
        <div className="space-y-1">
          <h1 className="page-title">Calendar</h1>
          <p className="text-muted">
            What is scheduled, published or waiting on you. Click a day to see its posts. Times are in{' '}
            {zoneLabel(timeZone)}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <nav aria-label="Month" className="flex items-center gap-1">
            <Link
              href={href(q, { month: shiftMonth(month, -1), day: 'all', page: undefined })}
              className="btn btn-sm"
              aria-label="Previous month"
            >
              <span className="rotate-180">
                <Icon name="chevron" size={15} />
              </span>
            </Link>
            <h2 className="min-w-40 text-center text-lg font-semibold">{monthName}</h2>
            <Link
              href={href(q, { month: shiftMonth(month, 1), day: 'all', page: undefined })}
              className="btn btn-sm"
              aria-label="Next month"
            >
              <Icon name="chevron" size={15} />
            </Link>
          </nav>
          <Link href={href(q, { month: undefined, day: undefined, page: undefined })} className="btn btn-sm">
            Today
          </Link>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {allTags.length ? (
              <nav aria-label="Filter by tag" className="flex flex-wrap items-center gap-2">
                {allTags.map((item) => (
                  <Link
                    key={item.id}
                    href={href(q, { tag: query.tag === item.id ? undefined : item.id, page: undefined })}
                    aria-current={query.tag === item.id ? 'true' : undefined}
                  >
                    <span className={query.tag === item.id ? 'rounded-full ring-2 ring-accent' : ''}>
                      <TagPill tag={item} />
                    </span>
                  </Link>
                ))}
              </nav>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <nav aria-label="Filter by status" className="flex flex-wrap gap-2">
            {STATE_FILTERS.map(([key, name]) => (
              <Link key={key} href={href(q, { state: key, page: undefined })} className={chip(state === key)}>
                {name}
              </Link>
            ))}
          </nav>
          {networks.length > 1 ? (
            <nav aria-label="Filter by network" className="flex flex-wrap gap-2">
              {networks.map((key) => (
                <Link
                  key={key}
                  href={href(q, { network: network === key ? undefined : key, page: undefined })}
                  className={`${chip(network === key)} gap-2 !pl-1.5`}
                >
                  <NetworkIcon network={key} size="sm" />
                  {NETWORK_LABEL[key] ?? key}
                </Link>
              ))}
            </nav>
          ) : null}
        </div>

        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <div className="grid grid-cols-7 border-b border-border bg-surface-2 text-xs font-medium text-muted">
            {WEEKDAYS.map((name) => (
              <div key={name} className="px-2 py-2 text-center sm:px-3 sm:text-left">
                {name}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {monthGrid(month)
              .flat()
              .map((cell) => {
                const count = counts.get(cell.date);
                const selected = chosen === cell.date;
                const isToday = cell.date === today;
                return (
                  <Link
                    key={cell.date}
                    href={href(q, {
                      day: cell.date,
                      page: undefined,
                      month: cell.inMonth ? month : cell.date.slice(0, 7),
                    })}
                    aria-current={selected ? 'date' : undefined}
                    aria-label={`${cell.date}${count ? `, ${count.total} ${count.total === 1 ? 'post' : 'posts'}` : ''}`}
                    className={`flex min-h-16 flex-col gap-1 border-r border-b border-line-soft p-1.5 hover:bg-surface-2 sm:min-h-24 sm:p-2 ${
                      cell.inMonth ? '' : 'bg-surface-2 text-muted'
                    } ${selected ? 'bg-accent-soft ring-2 ring-accent ring-inset' : ''}`}
                  >
                    <span
                      className={`grid size-6 place-items-center rounded-full text-xs sm:text-sm ${
                        isToday ? 'bg-[var(--action)] font-semibold text-white' : ''
                      }`}
                    >
                      {Number(cell.date.slice(8))}
                    </span>
                    {count ? (
                      <span
                        className={`w-fit rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                          count.failed
                            ? 'bg-danger-soft text-danger'
                            : count.scheduled
                              ? 'bg-accent-soft text-accent'
                              : 'bg-ok-soft text-ok'
                        }`}
                      >
                        {count.total}
                        <span className="hidden sm:inline"> {count.total === 1 ? 'post' : 'posts'}</span>
                      </span>
                    ) : null}
                  </Link>
                );
              })}
          </div>
        </div>

        <section aria-labelledby="day-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="day-heading" className="text-lg font-semibold">
                {heading}
              </h2>
              <p className="text-sm text-muted">
                {pageOf.total} {pageOf.total === 1 ? 'post' : 'posts'}
                {chosen ? (
                  <>
                    {' · '}
                    <Link href={href(q, { day: 'all', page: undefined })} className="text-accent hover:underline">
                      Show the whole month
                    </Link>
                  </>
                ) : null}
              </p>
            </div>
            <ViewToggle
              current={view}
              hrefs={{
                grid: href(q, { view: 'grid', page: undefined }),
                list: href(q, { view: 'list', page: undefined }),
              }}
            />
          </div>

          {pageOf.total === 0 ? (
            <div className="empty">
              <h3 className="font-medium">{inMonth.length ? 'Nothing matches' : 'No posts this month'}</h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted">
                {inMonth.length
                  ? 'Try another day or clear a filter.'
                  : 'Approve a weekly plan in Review work and its posts appear here.'}
              </p>
            </div>
          ) : view === 'grid' ? (
            <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {pageOf.items.map((post) => (
                <li key={post.id} className="card flex flex-col gap-3 p-5">
                  <PostItem post={post} allTags={allTags} timeZone={timeZone} />
                </li>
              ))}
            </ul>
          ) : (
            <ul className="card divide-y divide-line-soft">
              {pageOf.items.map((post) => (
                <li key={post.id} className="flex flex-col gap-3 px-5 py-4">
                  <PostItem post={post} allTags={allTags} timeZone={timeZone} />
                </li>
              ))}
            </ul>
          )}

          {pageOf.pages > 1 ? (
            <nav aria-label="Pages" className="flex items-center justify-between gap-3">
              {pageOf.page > 1 ? (
                <Link href={href(q, { page: String(pageOf.page - 1) })} className="btn btn-sm">
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <p className="text-sm text-muted">
                Page {pageOf.page} of {pageOf.pages}
              </p>
              {pageOf.page < pageOf.pages ? (
                <Link href={href(q, { page: String(pageOf.page + 1) })} className="btn btn-sm">
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </section>
      </section>
    </>
  );
}
