import type { Page } from '@playwright/test';
import { APP_URL, expect, isoToday, openSettings, readFolders, setUpCompany, test, watchErrors } from './helpers';

// The integrity of what was issued (ADR 0009, #71, #73): a folder as kontor wrote it passes the check, also with every
// PDF read; a price changed in an issued record, a deleted PDF and an edited line of the audit log are reported after
// the next start, on the overview and on the invoice itself.

const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name }).click();
const line = (page: Page, n: number) => page.getByRole('group', { name: `Position ${n}`, exact: true });

async function addCustomer(page: Page, name: string) {
  await nav(page, 'Kontakte');
  await page.getByRole('button', { name: 'Neuer Kontakt' }).click();
  await page.getByLabel('Firmenname').fill(name);
  await page.getByLabel('Straße und Hausnummer').fill('Ringstraße 5');
  await page.getByLabel('PLZ').fill('10115');
  await page.getByRole('textbox', { name: 'Ort', exact: true }).fill('Berlin');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: `„${name}“ gespeichert` })).toBeVisible();
}

async function issueInvoice(page: Page, subject: string, number: string) {
  await nav(page, 'Rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung', exact: true }).click();
  await page.getByLabel('Kunde').selectOption({ label: 'Kunde GmbH' });
  await page.getByLabel('Betreff').fill(subject);
  // a new draft is saved before it can be issued
  await expect(page.getByText('Speichere den Entwurf, um ihn auszustellen.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Freie Position' }).click();
  await line(page, 1).getByLabel('Bezeichnung').fill('Beratung');
  await line(page, 1).getByLabel('Menge').fill('8');
  await line(page, 1).getByLabel('Einzelpreis netto €').fill('95');
  await expect(page.getByText('Speichere den Entwurf, um ihn auszustellen.')).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByRole('table').getByRole('row').filter({ hasText: subject }).getByRole('button', { name: 'Kunde GmbH' }).click();
  await page.getByRole('button', { name: 'Rechnung ausstellen' }).click();
  await page.getByRole('group', { name: /^Rechnung jetzt ausstellen\?/ }).getByRole('button', { name: 'Jetzt ausstellen' }).click();
  await expect(page.getByRole('heading', { name: `Rechnung ${number}` })).toBeVisible();
  await page.getByRole('button', { name: 'Zurück zur Liste' }).first().click();
}

test('changes to issued invoices, their PDFs and the audit log are reported after the next start', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(APP_URL);
  await setUpCompany(page, { name: 'Alpha Studio', smallBusiness: false });
  await addCustomer(page, 'Kunde GmbH');
  const year = isoToday().slice(0, 4);
  const month = isoToday().slice(0, 7);
  const [first, second] = [`RE-${year}-0001`, `RE-${year}-0002`];
  await issueInvoice(page, 'Beratung Oktober', first);
  await issueInvoice(page, 'Beratung November', second);

  // as kontor wrote it: the check in the settings reads every PDF and finds everything as issued
  await openSettings(page, 'App');
  await page.getByRole('button', { name: 'Ausgestellte Dokumente prüfen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Alles wie ausgestellt: 2 Dokument(e) und das Protokoll geprüft.' })).toBeVisible();

  // behind kontor's back: the price in the first invoice's record goes up, the second PDF is deleted, the first log line is edited
  const files = await readFolders(page);
  const [recordPath] = Object.entries(files).find(([path, text]) => /^Ordner-1\/documents\/[^/]+\.json$/.test(path) && text.includes(`"number": "${first}"`)) ?? [];
  expect(recordPath).toBeDefined();
  await page.evaluate(
    ({ recordPath, pdfPath, auditPath }) => {
      const key = (path: string) => `kontor.e2e.dir.${path.replace('/', ':f:')}`;
      const read = (path: string) => (JSON.parse(localStorage.getItem(key(path)) ?? '{}') as { c: string }).c;
      const write = (path: string, c: string) => localStorage.setItem(key(path), JSON.stringify({ c, m: Date.now() }));
      const record = JSON.parse(read(recordPath)) as { lines: { unitPrice: number }[] };
      record.lines[0]!.unitPrice += 1_000;
      write(recordPath, JSON.stringify(record, null, 2));
      localStorage.removeItem(key(pdfPath));
      const lines = read(auditPath).trim().split('\n');
      lines[0] = JSON.stringify({ ...(JSON.parse(lines[0]!) as object), device: 'another-device' });
      write(auditPath, `${lines.join('\n')}\n`);
    },
    { recordPath: recordPath!, pdfPath: `Ordner-1/documents/issued/${second}.pdf`, auditPath: `Ordner-1/audit/${month}.jsonl` },
  );
  await page.reload();

  const notice = page.getByRole('status', { name: '3 Unstimmigkeit(en) bei ausgestellten Dokumenten oder im Protokoll' });
  await expect(notice).toContainText('kontor ändert nichts daran');
  await notice.getByText('Betroffene Dateien').click();
  const documentFile = recordPath!.slice('Ordner-1/'.length);
  await expect(notice).toContainText(`${first}: ${documentFile} wurde nach dem Ausstellen geändert.`);
  await expect(notice).toContainText(`${second}: Das PDF documents/issued/${second}.pdf fehlt.`);
  await expect(notice).toContainText(`audit/${month}.jsonl, Zeile 2: Die Kette des Protokolls ist hier unterbrochen`);
  await nav(page, 'Steuern');
  await expect(page.getByRole('status', { name: '3 Unstimmigkeit(en) bei ausgestellten Dokumenten oder im Protokoll' })).toBeVisible();

  // the invoice shows what its file holds now, marked as no longer as issued; nothing in the folder was changed
  await nav(page, 'Rechnungen');
  await page.getByRole('searchbox').fill(first);
  await page.getByRole('table').getByRole('row').nth(1).getByRole('button', { name: 'Kunde GmbH' }).click();
  await expect(page.getByRole('heading', { name: `Rechnung ${first}` })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Nicht mehr wie ausgestellt' })).toContainText(`${documentFile} wurde nach dem Ausstellen geändert.`);
  const after = await readFolders(page);
  expect(JSON.parse(after[recordPath!] ?? '{}')).toMatchObject({ lines: [{ unitPrice: 10_500 }] });
  expect(Object.keys(after)).not.toContain(`Ordner-1/documents/issued/${second}.pdf`);
  expect(errors).toEqual([]);
});
