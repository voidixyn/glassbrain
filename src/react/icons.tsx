'use client';
/* The library's icons: one stroke, currentColor. Shared by toolbar, detail panel and edit panel. */
export const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg className="gb-ico" viewBox="0 0 24 24" width={size} height={size} aria-hidden><path d={d} /></svg>
);
export const I = {
  id: 'M6.5 2.5h11a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4h-11a4 4 0 0 1-4-4v-11a4 4 0 0 1 4-4ZM7.5 8v8M11.5 8h1.75a4 4 0 0 1 0 8H11.5Z',
  enter: 'M8 8V5a1 1 0 0 1 1-1h11v16H9a1 1 0 0 1-1-1v-3M3 12h12m-4-4 4 4-4 4',
  exit: 'M8 8V5a1 1 0 0 1 1-1h11v16H9a1 1 0 0 1-1-1v-3M15 12H3m4-4-4 4 4 4',
  tree: 'M5 3v13a2 2 0 0 0 2 2h5M5 7h7M13 4h7v6h-7zM13 15h7v6h-7z',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Zm4.75 11.25L20 20',
  forward: 'M8.5 3.5 17 12l-8.5 8.5',
  back: 'M15.5 3.5 7 12l8.5 8.5',
  x: 'M6 6l12 12M18 6 6 18',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
  clear: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9l6 6m0-6-6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4',
  more: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  checks: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 5v5m0 3v.2',
  arrow: 'M5 12h13M13 7l5 5-5 5',
  flow: 'M8 5a2.75 2.75 0 1 1-5.5 0A2.75 2.75 0 0 1 8 5Zm0 0h8a3.5 3.5 0 0 1 0 7H8a3.5 3.5 0 0 0 0 7h7'
    + 'm-3-2.75L15 19l-3 2.75M21.5 19a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z',
  stack: 'M12 4 3 8.5l9 4.5 9-4.5L12 4ZM3 12.5l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5',
  edit: 'M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4',
  legend: 'M5 7h.01M9 7h10M5 12h.01M9 12h10M5 17h.01M9 17h10',
  reset: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  collapse: 'M6 15l6-6 6 6',
  file: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5',
};
