import Link from 'next/link';
import { Icon } from './icons';

/** Grid or list, as two links so the choice is in the address and works without script. */
export function ViewToggle({ current, hrefs }: { current: 'grid' | 'list'; hrefs: { grid: string; list: string } }) {
  return (
    <nav aria-label="Layout" className="inline-flex gap-1 rounded-xl border border-border bg-subtle p-1 text-sm">
      {(['grid', 'list'] as const).map((view) => (
        <Link
          key={view}
          href={hrefs[view]}
          aria-current={current === view ? 'page' : undefined}
          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-muted aria-[current=page]:bg-surface aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
        >
          <Icon name={view === 'grid' ? 'dashboard' : 'list'} size={15} />
          {view === 'grid' ? 'Grid' : 'List'}
        </Link>
      ))}
    </nav>
  );
}
