import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { APP_URL, expect, openSettings, readFolders, setUpCompany, test, watchErrors } from './helpers';

// the sidebar comes first; the settings have a section "Rechnungen" as well
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name }).first().click();
const line = (page: Page, n: number) => page.getByRole('group', { name: `Position ${n}`, exact: true });

test('an issued invoice gets an XRechnung beside its PDF, which can be downloaded and goes out with the mail', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(APP_URL);
  await setUpCompany(page, { name: 'Alpha Studio', smallBusiness: false });
  await nav(page, 'Kontakte');
  await page.getByRole('button', { name: 'Neuer Kontakt' }).click();
  await page.getByLabel('Firmenname').fill('Kunde GmbH');
  await page.getByLabel('Straße und Hausnummer').fill('Ringstraße 5');
  await page.getByLabel('PLZ').fill('10115');
  await page.getByRole('textbox', { name: 'Ort', exact: true }).fill('Berlin');
  await page.getByLabel('E-Mail für Rechnungen').fill('einkauf@kunde.example');
  await page.getByRole('button', { name: 'Speichern' }).click();

  await nav(page, 'Rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.getByLabel('Kunde').selectOption({ label: 'Kunde GmbH' });
  await page.getByLabel('Betreff').fill('Beratung');
  await page.getByRole('button', { name: 'Freie Position' }).click();
  await line(page, 1).getByLabel('Bezeichnung').fill('Beratung & Konzept');
  await line(page, 1).getByLabel('Menge').fill('8');
  await line(page, 1).getByLabel('Einzelpreis netto €').fill('95');

  // the company has no phone number yet: the invoice can be issued, but only as a PDF, and the form says why
  const issueCard = page.locator('#invoice-sec-issue');
  await expect(issueCard.getByRole('list', { name: /nur als PDF/ }).getByRole('listitem')).toHaveText(['Telefonnummer deines Unternehmens (Einstellungen)']);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await openSettings(page, 'Stammdaten');
  await page.getByRole('textbox', { name: 'Telefon' }).fill('+49 221 123456');
  await page.getByRole('button', { name: 'Speichern' }).first().click();

  await nav(page, 'Rechnungen');
  await page.getByRole('button', { name: 'Kunde GmbH' }).last().click();
  await expect(issueCard).toContainText('auch eine E-Rechnung (XRechnung)');
  await page.getByRole('button', { name: 'Rechnung ausstellen' }).click();
  await page.getByRole('group', { name: /^Rechnung jetzt ausstellen\?/ }).getByRole('button', { name: 'Jetzt ausstellen' }).click();
  const heading = page.getByRole('heading', { name: /^Rechnung RE-\d{4}-0001$/ });
  await expect(heading).toBeVisible();
  const number = ((await heading.textContent()) ?? '').replace('Rechnung ', '');

  // the file in the folder, the record and the download are the same XML
  const files = await readFolders(page);
  // the simulated folder keeps a written file as a data: URL
  const stored = Buffer.from((files[`Ordner-1/documents/issued/${number}.xml`] ?? '').replace(/^data:[^,]*,/, ''), 'base64').toString('utf8');
  expect(stored).toContain('<ram:Name>Beratung &amp; Konzept</ram:Name>');
  expect(stored).toContain('<ram:GrandTotalAmount>904.40</ram:GrandTotalAmount>');
  await expect(page.getByText(`documents/issued/${number}.xml`)).toBeVisible();
  const [xml] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'E-Rechnung (XML)' }).click()]);
  expect(xml.suggestedFilename()).toBe(`Rechnung_${number}_Kunde-GmbH.xml`);
  expect(readFileSync(await xml.path(), 'utf8')).toBe(stored);

  // the mail to a company attaches it, unless it is left out
  const sendCard = page.locator('section[aria-labelledby="send-section"]');
  const mail = async (attach: boolean) => {
    await sendCard.getByRole('button', { name: 'E-Mail vorbereiten' }).click();
    const choice = page.getByLabel('E-Rechnung (XRechnung, XML) mit anhängen');
    await expect(choice).toBeChecked();
    if (!attach) await choice.uncheck();
    const [eml] = await Promise.all([page.waitForEvent('download'), sendCard.getByRole('button', { name: 'E-Mail-Datei erstellen' }).click()]);
    return readFileSync(await eml.path(), 'utf8');
  };
  expect(await mail(true)).toContain(`Content-Type: application/xml; name="Rechnung_${number}_Kunde-GmbH.xml"`);
  expect(await mail(false)).not.toContain('application/xml');
  expect(errors).toEqual([]);
});
