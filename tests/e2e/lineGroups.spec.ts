import type { Page } from '@playwright/test';
import { APP_URL, expect, readFolders, setUpCompany, test, watchErrors } from './helpers';

// Groups of lines (F39): a quote with a sum per group, and the invoice made from it.

const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name }).click();
const line = (page: Page, n: string) => page.getByRole('group', { name: `Position ${n}`, exact: true });
const group = (page: Page, n: number) => page.getByRole('group', { name: `Gruppe ${n}`, exact: true });

async function fill(page: Page, n: string, name: string, price: string) {
  await line(page, n).getByLabel('Bezeichnung').fill(name);
  await line(page, n).getByLabel('Einzelpreis netto €').fill(price);
}

test('line groups: titles, numbers and sums in a quote, moved and dissolved, kept in the finalized quote and in its invoice', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(APP_URL);
  await setUpCompany(page, { name: 'Alpha Studio', smallBusiness: false });
  await nav(page, 'Kontakte');
  await page.getByRole('button', { name: 'Neuer Kontakt' }).click();
  await page.getByLabel('Firmenname').fill('Kunde GmbH');
  await page.getByRole('button', { name: 'Speichern' }).click();

  await nav(page, 'Angebote');
  await page.getByRole('button', { name: 'Neues Angebot' }).click();
  await page.getByLabel('Kunde').selectOption({ label: 'Kunde GmbH' });
  await expect(page.getByRole('checkbox', { name: 'Nur Gruppensummen zeigen' })).toHaveCount(0);

  // the lines that are there become a group, whose title gets the focus
  await page.getByRole('button', { name: 'Freie Position' }).click();
  await fill(page, '1', 'Kabel', '100');
  await page.getByRole('button', { name: 'Als Gruppe zusammenfassen' }).click();
  await expect(group(page, 1).getByLabel('Titel der Gruppe')).toBeFocused();
  await group(page, 1).getByLabel('Titel der Gruppe').pressSequentially('Material');
  await group(page, 1).getByRole('button', { name: 'Freie Position' }).click();
  await expect(line(page, '1.2').getByLabel('Bezeichnung')).toBeFocused();
  await fill(page, '1.2', 'Rohr', '50');
  await expect(group(page, 1)).toContainText('Summe Material150,00 €');

  // a second group needs a title
  await page.getByRole('button', { name: 'Gruppe hinzufügen' }).click();
  await fill(page, '2.1', 'Monteur', '1000');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(group(page, 2).getByText('Bitte ausfüllen.')).toBeVisible();
  await expect(group(page, 2).getByLabel('Titel der Gruppe')).toBeFocused();
  await group(page, 2).getByLabel('Titel der Gruppe').fill('Arbeitslohn');

  // a line goes over the border of its group and back; the focus stays on its button
  await page.getByRole('button', { name: 'Position 1.2 nach unten' }).click();
  await expect(group(page, 2)).toContainText('Summe Arbeitslohn1.050,00 €');
  await expect(page.getByRole('button', { name: 'Position 2.1 nach unten' })).toBeFocused();
  await page.getByRole('button', { name: 'Position 2.1 nach oben' }).click();
  await expect(group(page, 1)).toContainText('Summe Material150,00 €');

  // a group moves with its lines; a dissolved group keeps them
  await page.getByRole('button', { name: 'Gruppe 2 nach oben' }).click();
  await expect(group(page, 1).getByLabel('Titel der Gruppe')).toHaveValue('Arbeitslohn');
  await page.getByRole('button', { name: 'Gruppe 1 nach unten' }).click();
  await page.getByRole('button', { name: 'Gruppe hinzufügen' }).click();
  await fill(page, '3.1', 'Messung', '45');
  await page.getByRole('button', { name: 'Gruppe 3 auflösen' }).click();
  await expect(line(page, '3').getByLabel('Bezeichnung')).toHaveValue('Messung');
  await expect(page.getByLabel('Summen', { exact: true })).toContainText('Summe netto1.195,00 €');

  await page.getByRole('checkbox', { name: 'Nur Gruppensummen zeigen' }).check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  const rows = page.getByRole('table').getByRole('row');
  await rows.nth(1).getByRole('button', { name: 'Kunde GmbH' }).click();
  await expect(page.getByRole('checkbox', { name: 'Nur Gruppensummen zeigen' })).toBeChecked();
  await page.getByRole('button', { name: 'Angebot abschließen' }).click();
  await page.getByRole('button', { name: 'Jetzt abschließen' }).click();

  // the finalized quote shows its groups
  await expect(page.getByRole('rowheader', { name: '1 Material' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Summe Material' })).toContainText('150,00 €');
  const quote = Object.entries(await readFolders(page))
    .filter(([path]) => /^Ordner-1\/documents\/[^/]+\.json$/.test(path))
    .map(([, text]) => JSON.parse(text) as { groupTotalsOnly: boolean; lines: { name: string; group: string }[] })[0];
  expect(quote?.groupTotalsOnly).toBe(true);
  expect(quote?.lines.map((l) => [l.group, l.name])).toEqual([
    ['Material', 'Kabel'],
    ['Material', 'Rohr'],
    ['Arbeitslohn', 'Monteur'],
    ['', 'Messung'],
  ]);

  // its invoice has the same groups; the choice is only for quotes
  await page.getByRole('button', { name: 'Rechnung erstellen' }).click();
  await expect(group(page, 1).getByLabel('Titel der Gruppe')).toHaveValue('Material');
  await expect(line(page, '2.1').getByLabel('Bezeichnung')).toHaveValue('Monteur');
  await expect(page.getByRole('checkbox', { name: 'Nur Gruppensummen zeigen' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
