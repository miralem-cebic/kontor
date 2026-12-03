import type { Page } from '@playwright/test';
import { APP_URL, expect, setUpCompany, test, watchErrors } from './helpers';

// Long lists show 100 rows at a time (#89): with thousands of records, every keystroke in the search box re-rendered
// every row. The company gets 250 contacts, expenses and invoices: one of each made in the app, then copied in its
// folder, as a company of many years would have them.

const COUNT = 250;
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
const bodyRows = (page: Page) => page.getByRole('table').locator('tbody tr');

/**
 * Copies the one record of `collection` in the simulated folder until there are COUNT, each with a new ID and a number
 * appended to `field`, then reloads the page so that the app reads them.
 */
async function multiply(page: Page, collection: string, field: string) {
  await page.evaluate(() => window.__e2e?.flush());
  await page.evaluate(
    ({ collection, field, count }) => {
      const prefix = `kontor.e2e.dir.Ordner-1:f:${collection}/`;
      const keys = Object.keys(localStorage).filter((k) => k.startsWith(prefix) && k.endsWith('.json'));
      if (keys.length !== 1) throw new Error(`expected one file in ${collection}, found ${keys.length}`);
      const key = keys[0] as string;
      const entry = JSON.parse(localStorage.getItem(key) ?? '{}') as { c: string; m: number };
      const record = JSON.parse(entry.c) as Record<string, unknown> & { id: string };
      for (let i = 1; i < count; i++) {
        const id = crypto.randomUUID();
        const copy = { ...record, id, [field]: `${String(record[field])} ${String(i).padStart(3, '0')}` };
        localStorage.setItem(key.replace(record.id, id), JSON.stringify({ c: JSON.stringify(copy), m: entry.m }));
      }
    },
    { collection, field, count: COUNT },
  );
}

const moreButton = (page: Page) => page.getByRole('button', { name: /^Weitere \d+ anzeigen$/ });

/**
 * The list shows the first 100 rows, then 100 more, then the last 50. The focus moves to the link of the first new
 * row, which shows `text(row)`.
 */
async function pageThrough(page: Page, text: (row: number) => string) {
  await expect(bodyRows(page)).toHaveCount(100);
  await expect(page.getByText(`100 von ${COUNT} angezeigt`)).toBeVisible();
  await page.getByRole('button', { name: 'Weitere 100 anzeigen' }).click();
  await expect(bodyRows(page)).toHaveCount(200);
  await expect(page.getByText(`200 von ${COUNT} angezeigt`)).toBeVisible();
  await expect(bodyRows(page).nth(100).getByRole('button')).toBeFocused();
  await expect(bodyRows(page).nth(100)).toContainText(text(100));
  await page.getByRole('button', { name: 'Weitere 50 anzeigen' }).click();
  await expect(bodyRows(page)).toHaveCount(COUNT);
  await expect(bodyRows(page).nth(200).getByRole('button')).toBeFocused();
  await expect(bodyRows(page).nth(200)).toContainText(text(200));
  await expect(moreButton(page)).toHaveCount(0);
}

test('long lists of contacts, expenses and invoices show 100 rows at a time', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(APP_URL);
  await setUpCompany(page, { name: 'Alpha Studio' });

  // one contact, one expense and one invoice draft, made in the app
  await nav(page, 'Kontakte');
  await page.getByRole('button', { name: 'Neuer Kontakt' }).click();
  await page.getByLabel('Firmenname').fill('Kunde');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: '„Kunde“ gespeichert' })).toBeVisible();
  await nav(page, 'Ausgaben');
  await page.getByRole('button', { name: 'Neue Ausgabe' }).click();
  await page.getByLabel('Lieferant').fill('Lieferant');
  await page.getByLabel('Betrag in € (brutto)').fill('49,99');
  await page.getByLabel('Umsatzsteuer auf dem Beleg').selectOption({ label: 'Deutsche Umsatzsteuer' });
  await page.getByLabel('Datum der Zahlung').fill('2026-10-28');
  await page.getByRole('button', { name: 'Ausgabe speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ausgabe von „Lieferant“ gespeichert' })).toBeVisible();
  await nav(page, 'Rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.getByLabel('Kunde').selectOption({ label: 'Kunde' });
  await page.getByLabel('Betreff').fill('Projekt');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Rechnungsentwurf für „Kunde“ gespeichert' })).toBeVisible();

  await multiply(page, 'contacts', 'name');
  await multiply(page, 'expenses', 'supplier');
  await multiply(page, 'documents', 'subject');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Übersicht' })).toBeVisible();

  // contacts, sorted by name: "Kunde", "Kunde 001", …
  await nav(page, 'Kontakte');
  await pageThrough(page, (row) => `Kunde ${row}`);
  // a search starts again with the first page, and its matches are paged too
  await page.getByLabel('Kontakte durchsuchen').fill('kunde');
  await expect(bodyRows(page)).toHaveCount(100);
  await expect(page.getByText(`100 von ${COUNT} angezeigt`)).toBeVisible();
  await page.getByLabel('Kontakte durchsuchen').fill('Kunde 24');
  await expect(bodyRows(page)).toHaveCount(10);
  await expect(bodyRows(page).first()).toContainText('Kunde 240');
  await expect(moreButton(page)).toHaveCount(0);
  // back to the whole list: the first page again, not the pages shown before the search
  await page.getByLabel('Kontakte durchsuchen').fill('');
  await expect(bodyRows(page)).toHaveCount(100);
  await expect(page.getByText(`100 von ${COUNT} angezeigt`)).toBeVisible();

  // expenses, all on the same day, by supplier
  await nav(page, 'Ausgaben');
  await pageThrough(page, (row) => `Lieferant ${row}`);

  // invoices: the counts of the filters cover every invoice, not only the rows shown
  await nav(page, 'Rechnungen');
  const filters = page.getByRole('group', { name: 'Nach Status filtern' });
  await expect(filters.getByRole('button', { name: /^Alle/ })).toHaveText(`Alle ${COUNT}`);
  await expect(filters.getByRole('button', { name: /^Entwürfe/ })).toHaveText(`Entwürfe ${COUNT}`);
  await pageThrough(page, (row) => `Projekt ${row}`);
  // another filter and back: the first page again
  await filters.getByRole('button', { name: /^Offen/ }).click();
  await expect(page.getByText('Keine Rechnungen gefunden.')).toBeVisible();
  await filters.getByRole('button', { name: /^Alle/ }).click();
  await expect(bodyRows(page)).toHaveCount(100);
  expect(errors).toEqual([]);
});
