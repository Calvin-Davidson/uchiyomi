// The feed read by scrolling: every short under the one before it, in one column (components/ShortsColumn.tsx). Where each
// page lies is worked out from the sizes the server gave and never measured back, as the library's reader does it for
// its chapters; the arithmetic under this is its own (lib/readerWindow.ts).
import { indexAt, type View } from './readerWindow';
import type { ShortCard } from './shorts';

/** Between two shorts: the lines that say what comes next. */
export const BETWEEN = 132;
/** Where on the screen the page being read is looked for, from its top. */
export const PROBE = 0.4;
/** A page that says no size is taken to be shaped like most. */
export const USUAL = 1.45;

/** Where everything lies in the column, from its top, in pixels. */
export interface ColumnMap {
  /** Every page in order: whose it is, which one, and of how many. */
  rows: Array<{ short: number; page: number; of: number }>;
  tops: number[];
  heights: number[];
  /** Where each short begins, with the lines that announce it. One more than there are shorts: the last is the end. */
  starts: number[];
  /** Each short's first row. */
  first: number[];
}

export function layShorts(list: ReadonlyArray<Pick<ShortCard, 'pages'>>, width: number, gap: number): ColumnMap {
  const c: ColumnMap = { rows: [], tops: [], heights: [], starts: [], first: [] };
  let y = 0;
  list.forEach(({ pages }, short) => {
    c.starts.push(y);
    if (short) y += BETWEEN;
    c.first.push(c.rows.length);
    pages.forEach(([w, h], i) => {
      const height = width * (w && h ? h / w : USUAL);
      c.rows.push({ short, page: i + 1, of: pages.length });
      c.tops.push(y);
      c.heights.push(height);
      y += height + (i < pages.length - 1 ? gap : 0);
    });
  });
  c.starts.push(y);
  return c;
}

/**
 * The short and the page being read, and how many of its pages have been reached. Past the end of the last one, `short` is
 * one more than there are. A page can be ten screens tall, so the last one is reached once its end has shown.
 */
export function readAt(c: ColumnMap, view: View): { short: number; page: number; reached: number } {
  const y = view.top + view.height * PROBE;
  const end = c.starts.length - 1;
  if (!c.rows.length || y >= c.starts[end]) return { short: end, page: 1, reached: 0 };
  const { short, page, of } = c.rows[indexAt(c.tops, y)];
  const last = c.first[short] + of - 1;
  const ended = c.tops[last] + c.heights[last] <= view.top + view.height + 4;
  return { short, page, reached: ended ? of : Math.min(page, of - 1) };
}

/** How far to scroll for a short to open at a page. At its first, the lines that say what it is come with it. */
export const offsetOf = (c: ColumnMap, short: number, page: number): number => (page > 1 ? c.tops[c.first[short] + page - 1] : c.starts[short]) ?? 0;
