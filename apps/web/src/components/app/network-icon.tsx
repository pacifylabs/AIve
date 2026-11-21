import type { ReactNode } from 'react';

/** A simple mark and brand colour for each network, so a connection is recognised before its name is read. */
const MARKS: Record<string, { bg: string; mark: ReactNode }> = {
  facebook: {
    bg: '#1877f2',
    mark: (
      <path
        d="M14.5 8.5H16V5.6h-2A3.4 3.4 0 0 0 10.6 9v1.8H8.5v3h2.1V20h3v-6.2h2.2l.5-3h-2.7V9.3c0-.5.4-.8.9-.8Z"
        fill="currentColor"
        stroke="none"
      />
    ),
  },
  instagram: {
    bg: 'linear-gradient(135deg,#f58529,#dd2a7b 55%,#8134af)',
    mark: (
      <>
        <rect x="5" y="5" width="14" height="14" rx="4" />
        <circle cx="12" cy="12" r="3.2" />
        <path d="M16.2 7.8h.01" />
      </>
    ),
  },
  linkedin: { bg: '#0a66c2', mark: <path d="M7.5 10v7M7.5 7v.01M11.5 17v-7M11.5 13a3 3 0 0 1 6 0v4" /> },
  x: { bg: '#0f1419', mark: <path d="M6 5.5l12 13M18 5.5l-5.2 5.8M6 18.5l5.2-5.8" /> },
  threads: {
    bg: '#0f1419',
    mark: (
      <path d="M16.5 10.2c-.4-2.4-2-3.7-4.3-3.7-2.7 0-4.2 2-4.2 5.5s1.6 5.5 4.3 5.5c2.2 0 3.6-1.2 3.6-2.8 0-1.8-1.7-2.6-3.7-2.6-1.3 0-2.2.5-2.2 1.4 0 .8.7 1.2 1.6 1.2 1.9 0 2.7-1.5 2.7-4.5" />
    ),
  },
  tiktok: { bg: '#0f1419', mark: <path d="M13.5 5v9.2a2.7 2.7 0 1 1-2.7-2.7M13.5 5c.3 2 1.7 3.4 3.7 3.6" /> },
  telegram: {
    bg: '#229ed9',
    mark: <path d="M18.5 6 5.5 11.2l4 1.5 1.4 4.3 2.2-2.6 3.6 2.6L18.5 6ZM9.5 12.7l6.7-4.4-5.3 5.7" />,
  },
  discord: {
    bg: '#5865f2',
    mark: (
      <>
        <path d="M7 8.5c1.6-1 3-1.4 5-1.4s3.4.4 5 1.4c1.2 2.6 1.7 5 1.5 7.5-1.2.9-2.4 1.4-3.5 1.6l-.8-1.4M7 8.5C5.8 11 5.3 13.5 5.5 16c1.2.9 2.4 1.4 3.5 1.6l.8-1.4" />
        <path d="M9.5 12.2h.01M14.5 12.2h.01" />
      </>
    ),
  },
};

const SIZES = { sm: 'size-8 rounded-lg', md: 'size-11 rounded-xl', lg: 'size-14 rounded-2xl' };

/** The network's mark on its brand colour. Decorative: the network's name is always beside it. */
export function NetworkIcon({ network, size = 'md' }: { network: string; size?: keyof typeof SIZES }) {
  const found = MARKS[network];
  return (
    <span
      aria-hidden="true"
      className={`grid flex-none place-items-center text-white ${SIZES[size]}`}
      style={{ background: found?.bg ?? '#64748b' }}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-[60%]"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {found?.mark ?? <circle cx="12" cy="12" r="5" />}
      </svg>
    </span>
  );
}
