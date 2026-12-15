import { useEffect, useRef, useState, type RefObject } from 'react';
import { currentLang, t } from '../i18n';

// Long lists show their rows a page at a time (#89): with every row of a company of ten years in the table, each
// keystroke in the search box took seconds. Paging rather than virtual scrolling keeps the table a plain table for
// screen readers, the browser's find and printing.

/** How many rows a list shows at first, and how many more each "show more" adds */
export const PAGE_SIZE = 100;

/**
 * The rows of a list up to the current page. `restart` is what the list is searched and filtered by: when it changes,
 * the list starts again with one page.
 */
export function usePaged<T>(items: readonly T[], restart: string): { rows: readonly T[]; showMore: () => void } {
  const [paged, setPaged] = useState({ restart, limit: PAGE_SIZE });
  // stored, not only derived, so that going back to an earlier search or filter does not bring back its pages
  if (paged.restart !== restart) setPaged({ restart, limit: PAGE_SIZE });
  const limit = paged.restart === restart ? paged.limit : PAGE_SIZE;
  return {
    rows: items.length > limit ? items.slice(0, limit) : items,
    showMore: () => setPaged({ restart, limit: limit + PAGE_SIZE }),
  };
}

/**
 * Below a paged table: how many of its rows are shown, and the button for the next page. The focus moves to the first
 * new row, so that a keyboard or screen reader user continues where the list grew.
 */
export function ShowMore({ table, shown, total, onMore }: { table: RefObject<HTMLTableElement | null>; shown: number; total: number; onMore: () => void }) {
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    const index = firstNew.current;
    if (index === null || shown <= index) return;
    firstNew.current = null;
    table.current?.tBodies[0]?.rows[index]?.querySelector<HTMLElement>('button, a[href], input, select, textarea')?.focus();
  }, [shown, table]);
  if (shown >= total) return null;
  const lang = currentLang();
  return (
    <p className="show-more">
      <span>{t('list.shown', { shown: shown.toLocaleString(lang), total: total.toLocaleString(lang) })}</span>
      <button
        type="button"
        className="btn"
        onClick={() => {
          firstNew.current = shown;
          onMore();
        }}
      >
        {t('list.showMore', { n: Math.min(PAGE_SIZE, total - shown).toLocaleString(lang) })}
      </button>
    </p>
  );
}
