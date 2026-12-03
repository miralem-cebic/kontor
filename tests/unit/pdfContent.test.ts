import { describe, expect, it } from 'vitest';
import { makeAccount, makeCancellation, makeContact, makeInvoice, makeQuote } from '../../src/data/schema';
import { newDocumentId } from '../../src/data/ids';
import type { BankAccount } from '../../src/data/types';
import { documentContent as contentOf, footerColumns, pdfFileName, recipientLines, type DocumentContent, type PdfSource } from '../../src/pdf/content';
import { basisPoints, cents, quantity } from '../../src/domain/money';
import { sampleCompany, sampleContact, sampleInvoice, sampleIssued, sampleLine, sampleQuote } from './fixtures';

const company = sampleCompany({ invoiceDefaults: { ...sampleCompany().invoiceDefaults, footer: 'Amtsgericht Köln' } });
const customer = makeContact(sampleContact());
const account = company.bank.accounts[0] as BankAccount;
const inAustria = makeContact(sampleContact({ nameLine2: '', contactPerson: '', address: { street: 'Ring 1', postalCode: '1010', city: 'Wien', country: 'AT' }, vatId: 'ATU12345678' }));
const invoice = (over: Parameters<typeof sampleInvoice>[0] = {}, who = customer) => makeInvoice(who.id, account.id, sampleInvoice(over), null);
/** Amounts and rates come with a no-break space before "€" and "%"; the tests read them as plain spaces */
const documentContent = (s: PdfSource): DocumentContent => JSON.parse(JSON.stringify(contentOf(s)).replace(/\u00a0/g, ' ')) as DocumentContent;
const src = (over: Partial<PdfSource>): PdfSource => ({ company, document: invoice(), customer, account, organiser: null, lang: 'de', number: null, ...over });

describe('the content of an invoice', () => {
  const c = documentContent(src({}));

  it('is a draft: the watermark, the title and no number yet', () => {
    expect(c.watermark).toBe('ENTWURF');
    expect(c.title).toBe('Rechnungsentwurf');
    expect(c.info[0]).toEqual({ label: 'Rechnungsnummer', value: 'Entwurf' });
  });

  it('has the return address, the recipient and the information block', () => {
    expect(c.senderLine).toBe('Muster Design · Hauptstraße 1 · 50667 Köln');
    expect(c.recipient).toEqual(['Kunde GmbH', 'Einkauf', 'z. Hd. Max Muster', 'Ringstraße 5', '10115 Berlin']);
    expect(c.info.map((r) => `${r.label}: ${r.value}`)).toEqual([
      'Rechnungsnummer: Entwurf',
      'Rechnungsdatum: 31.10.2026',
      'Leistungszeitraum: 01.10.2026 – 31.10.2026',
      'Fällig am: 14.11.2026',
      'Kundennummer: K-1001',
      'Ihre E-Mail: einkauf@kunde.example',
      'Ihre Bestellnummer: PO-4711',
    ]);
  });

  it('lists the lines with VAT and the totals per rate', () => {
    expect(c.table.showRate).toBe(true);
    expect(c.table.rows[0]).toEqual({ pos: '1', name: 'Webdesign', description: '', quantity: '12,5', unit: 'Stunde', price: '85,00 €', rate: '19 %', total: '1.062,50 €' });
    expect(c.totals.map((t) => `${t.label}: ${t.value}${t.grand ? ' (grand)' : ''}`)).toEqual([
      'Summe netto: 1.362,50 €',
      'Umsatzsteuer 7 % auf 300,00 €: 21,00 €',
      'Umsatzsteuer 19 % auf 1.062,50 €: 201,88 €',
      'Gesamtbetrag: 1.585,38 € (grand)',
    ]);
  });

  it('asks for payment by the due date to the chosen account, and has the footer', () => {
    expect(c.notes).toEqual(['Bitte überweisen Sie 1.585,38 € bis zum 14.11.2026 auf das unten genannte Konto.']);
    expect(c.footer).toEqual({
      text: 'Amtsgericht Köln',
      columns: [
        ['Muster Design', 'Erika Mustermann', 'Hauptstraße 1', '50667 Köln'],
        ['Tel. +49 221 123456', 'erika@example.com'],
        ['Steuernummer 12/345/67890', 'USt-IdNr. DE136695976'],
        ['Erika Mustermann', 'IBAN DE89 3704 0044 0532 0130 00', 'BIC COBADEFFXXX'],
      ],
    });
    expect(c.meta).toEqual({ title: 'Rechnungsentwurf – Kunde GmbH – 31.10.2026', author: 'Muster Design', subject: 'Website-Relaunch', fileName: 'Rechnungsentwurf_2026-10-31_Kunde-GmbH.pdf' });
  });

  it('due at once, or paid by PayPal', () => {
    expect(documentContent(src({ document: invoice({ paymentTermDays: 0 }) })).notes).toEqual(['Bitte überweisen Sie 1.585,38 € sofort ohne Abzug auf das unten genannte Konto.']);
    const paypal: BankAccount = makeAccount({ kind: 'paypal', name: '', email: 'erika@example.com' });
    const c2 = documentContent(src({ account: paypal }));
    expect(c2.notes).toEqual(['Bitte zahlen Sie 1.585,38 € bis zum 14.11.2026 per PayPal an erika@example.com.']);
    expect(c2.footer.columns.at(-1)).toEqual(['PayPal erika@example.com']);
  });

  it('reverse charge: no VAT, the note, both VAT IDs, and the country abroad in capitals', () => {
    const c2 = documentContent(src({ document: invoice({ taxTreatment: 'reverseCharge' }, inAustria), customer: inAustria }));
    expect(c2.recipient).toEqual(['Kunde GmbH', 'Ring 1', '1010 Wien', 'ÖSTERREICH']);
    expect(c2.table.showRate).toBe(false);
    expect(c2.table.rows.map((r) => r.rate)).toEqual(['', '']);
    expect(c2.totals).toEqual([{ label: 'Gesamtbetrag', value: '1.362,50 €', grand: true }]);
    expect(c2.notes.slice(0, 2)).toEqual(['Steuerschuldnerschaft des Leistungsempfängers', 'USt-IdNr. des Leistungsempfängers: ATU12345678 · Unsere USt-IdNr.: DE136695976']);
  });

  it('a service not taxable in Germany says so, without VAT IDs', () => {
    const c2 = documentContent(src({ document: invoice({ taxTreatment: 'notTaxable' }) }));
    expect(c2.notes[0]).toBe('Nicht im Inland steuerbare Leistung (Leistungsort im Ausland, § 3a UStG)');
    expect(c2.notes).toHaveLength(2);
  });

  it('in English', () => {
    const c2 = documentContent(src({ lang: 'en' }));
    expect(c2.title).toBe('Draft invoice');
    expect(c2.info[1]).toEqual({ label: 'Invoice date', value: '31/10/2026' });
    expect(c2.totals.at(-1)).toEqual({ label: 'Total', value: '€1,585.38', grand: true });
    expect(c2.pageLabel).toBe('Page {n} of {m}');
  });
});

describe('the parts of the footer (F26)', () => {
  const withParts = (footerParts: { address: boolean; phone: boolean; email: boolean }) =>
    sampleCompany({ invoiceDefaults: { ...company.invoiceDefaults, footerParts } });
  const footerOf = (parts: { address: boolean; phone: boolean; email: boolean }, lang: 'de' | 'en' = 'de') =>
    documentContent(src({ company: withParts(parts), lang })).footer.columns;

  it('shows every part by default', () => {
    expect(footerOf({ address: true, phone: true, email: true })).toEqual([
      ['Muster Design', 'Erika Mustermann', 'Hauptstraße 1', '50667 Köln'],
      ['Tel. +49 221 123456', 'erika@example.com'],
      ['Steuernummer 12/345/67890', 'USt-IdNr. DE136695976'],
      ['Erika Mustermann', 'IBAN DE89 3704 0044 0532 0130 00', 'BIC COBADEFFXXX'],
    ]);
  });

  it('leaves out the phone number, the email or the address as chosen', () => {
    expect(footerOf({ address: true, phone: false, email: true })[1]).toEqual(['erika@example.com']);
    expect(footerOf({ address: true, phone: true, email: false })[1]).toEqual(['Tel. +49 221 123456']);
    const noAddress = footerOf({ address: false, phone: true, email: true });
    expect(noAddress).toHaveLength(3);
    expect(noAddress[0]).toEqual(['Tel. +49 221 123456', 'erika@example.com']);
  });

  it('leaves out a column that has nothing left, and never the tax numbers or the account', () => {
    const columns = footerOf({ address: false, phone: false, email: false });
    expect(columns).toEqual([['Steuernummer 12/345/67890', 'USt-IdNr. DE136695976'], ['Erika Mustermann', 'IBAN DE89 3704 0044 0532 0130 00', 'BIC COBADEFFXXX']]);
  });

  it('a dunning letter follows the choice stored in the snapshot of its invoice', () => {
    // the snapshot of an issued document holds the company as it was; the letter is made from it
    const parts = { address: true, phone: false, email: false };
    const snapshotCompany = { ...company, invoiceDefaults: { ...company.invoiceDefaults, footerParts: parts } };
    expect(footerColumns(snapshotCompany, account, 'de')[1]).toEqual(['Steuernummer 12/345/67890', 'USt-IdNr. DE136695976']);
  });

  it('is labelled in the language of the document', () => {
    expect(footerOf({ address: true, phone: true, email: true }, 'en')[1]).toEqual(['Phone +49 221 123456', 'erika@example.com']);
  });
});

describe('the email and phone of the customer (F31)', () => {
  const withPhone = makeContact(sampleContact({ contact: { email: 'einkauf@kunde.example', phone: '+49 30 123456' } }));
  const rows = (c: DocumentContent) => c.info.map((r) => `${r.label}: ${r.value}`);

  it('are in the information block of an invoice, not in the address field', () => {
    const c = documentContent(src({ document: invoice({}, withPhone), customer: withPhone }));
    expect(rows(c)).toContain('Ihre E-Mail: einkauf@kunde.example');
    expect(rows(c)).toContain('Ihr Telefon: +49 30 123456');
    expect(c.recipient).toEqual(['Kunde GmbH', 'Einkauf', 'z. Hd. Max Muster', 'Ringstraße 5', '10115 Berlin']);
  });

  it('print nothing when the customer has none, or when the contact is gone', () => {
    const none = makeContact(sampleContact({ contact: { email: '', phone: '' } }));
    expect(documentContent(src({ customer: none })).info.map((r) => r.label)).not.toContain('Ihre E-Mail');
    expect(documentContent(src({ customer: none })).info.map((r) => r.label)).not.toContain('Ihr Telefon');
    expect(documentContent(src({ customer: null })).info.map((r) => r.label)).not.toContain('Ihre E-Mail');
  });

  it('are in the information block of a quote and of a cancellation', () => {
    const quote = documentContent({ company, document: makeQuote(withPhone.id, sampleQuote()), customer: withPhone, account, organiser: null, lang: 'de', number: 'AN-2026-0001' });
    expect(rows(quote)).toEqual(expect.arrayContaining(['Ihre E-Mail: einkauf@kunde.example', 'Ihr Telefon: +49 30 123456']));
    const original = { ...invoice({}, withPhone), issued: sampleIssued('RE-2026-0001') };
    const cancellation = documentContent(src({ document: makeCancellation(original, '2026-11-05', newDocumentId()), customer: withPhone, number: 'RE-2026-0002' }));
    expect(rows(cancellation)).toEqual(expect.arrayContaining(['Ihre E-Mail: einkauf@kunde.example', 'Ihr Telefon: +49 30 123456']));
  });

  it('are labelled in the language of the document', () => {
    const c = documentContent(src({ document: invoice({}, withPhone), customer: withPhone, lang: 'en' }));
    expect(rows(c)).toEqual(expect.arrayContaining(['Your email: einkauf@kunde.example', 'Your phone: +49 30 123456']));
  });
});

describe('the time and place of the service, the ticket and the participant (F32)', () => {
  const rows = (c: DocumentContent) => c.info.map((r) => `${r.label}: ${r.value}`);
  const event = { serviceLocation: 'Wertheim', ticketNumber: 'T-4711', participant: 'Max Muster' };
  const oneDay = { kind: 'date' as const, date: '2026-11-26' };
  const twoDays = { kind: 'period' as const, start: '2026-11-26', end: '2026-11-27' };

  it('are in the information block below the date of the service, before the due date', () => {
    const c = documentContent(src({ document: invoice({ service: twoDays, serviceTime: { start: '09:00', end: '16:00' }, ...event }) }));
    expect(rows(c).slice(2, 7)).toEqual([
      'Leistungszeitraum: 26.11.2026, 09:00 Uhr – 27.11.2026, 16:00 Uhr',
      'Ort: Wertheim',
      'Ticket-Nr.: T-4711',
      'Teilnehmer: Max Muster',
      'Fällig am: 14.11.2026',
    ]);
  });

  it('a time on one day, a start time only, or no time', () => {
    const service = (over: Parameters<typeof sampleInvoice>[0]) => rows(documentContent(src({ document: invoice(over) })))[2];
    expect(service({ service: oneDay, serviceTime: { start: '09:00', end: '16:00' } })).toBe('Leistungsdatum: 26.11.2026, 09:00–16:00 Uhr');
    expect(service({ service: oneDay, serviceTime: { start: '19:30', end: '' } })).toBe('Leistungsdatum: 26.11.2026, 19:30 Uhr');
    expect(service({ service: twoDays, serviceTime: { start: '09:00', end: '' } })).toBe('Leistungszeitraum: 26.11.2026, 09:00 Uhr – 27.11.2026');
    expect(service({ service: oneDay })).toBe('Leistungsdatum: 26.11.2026');
  });

  it('print nothing when they are empty', () => {
    expect(rows(documentContent(src({}))).join()).not.toMatch(/Ort|Ticket|Teilnehmer/);
  });

  it('are labelled in the language of the document', () => {
    const c = documentContent(src({ lang: 'en', document: invoice({ service: oneDay, serviceTime: { start: '09:00', end: '16:00' }, ...event }) }));
    expect(rows(c).slice(2, 6)).toEqual(['Date of service: 26/11/2026, 09:00–16:00', 'Place: Wertheim', 'Ticket no.: T-4711', 'Participant: Max Muster']);
    const period = documentContent(src({ lang: 'en', document: invoice({ service: twoDays, serviceTime: { start: '09:00', end: '16:00' } }) }));
    expect(rows(period)[2]).toBe('Period of service: 26/11/2026, 09:00 – 27/11/2026, 16:00');
  });

  it('a cancellation repeats them, as it names the same service', () => {
    const original = { ...invoice({ service: oneDay, serviceTime: { start: '09:00', end: '16:00' }, ...event }), issued: sampleIssued('RE-2026-0001') };
    const c = documentContent(src({ document: makeCancellation(original, '2026-11-30', newDocumentId()), number: 'RE-2026-0002' }));
    expect(rows(c)).toEqual(expect.arrayContaining(['Leistungsdatum: 26.11.2026, 09:00–16:00 Uhr', 'Ort: Wertheim', 'Ticket-Nr.: T-4711', 'Teilnehmer: Max Muster']));
  });
});

describe('the organiser of an invoice issued on behalf of another party (F33)', () => {
  const organiser = sampleContact({
    name: 'Event GmbH',
    nameLine2: 'Veranstaltungen',
    contactPerson: 'Eva Event',
    address: { street: 'Am Markt 1', postalCode: '97877', city: 'Wertheim', country: 'DE' },
    vatId: 'DE123456789',
  });

  it('is a block of its own with the name, the address and the VAT ID, not the contact person', () => {
    expect(documentContent(src({ organiser })).organiser).toEqual({
      heading: 'Veranstalter',
      lines: ['Event GmbH', 'Veranstaltungen', 'Am Markt 1', '97877 Wertheim', 'USt-IdNr. DE123456789'],
    });
  });

  it('abroad with the country, without a VAT ID or an address when the contact has none, and in English', () => {
    const inAustria = { ...organiser, nameLine2: '', address: { street: 'Ring 1', postalCode: '1010', city: 'Wien', country: 'AT' }, vatId: 'ATU12345678' };
    expect(documentContent(src({ organiser: inAustria, lang: 'en' })).organiser).toEqual({ heading: 'Organiser', lines: ['Event GmbH', 'Ring 1', '1010 Wien', 'AUSTRIA', 'VAT ID ATU12345678'] });
    expect(documentContent(src({ organiser: { ...organiser, nameLine2: '', address: null, vatId: '' } })).organiser?.lines).toEqual(['Event GmbH']);
  });

  it('changes neither the totals, the VAT note, the payment request nor the issuer', () => {
    const without = documentContent(src({}));
    const withOrganiser = documentContent(src({ organiser }));
    expect(without.organiser).toBeNull();
    expect({ ...withOrganiser, organiser: null }).toEqual(without);
    const small = documentContent(src({ company: sampleCompany({ tax: { ...company.tax, vat: { kind: 'smallBusiness' } } }), organiser }));
    expect(small.notes[0]).toBe(documentContent(src({ company: sampleCompany({ tax: { ...company.tax, vat: { kind: 'smallBusiness' } } }) })).notes[0]);
  });

  it('a quote has none', () => {
    expect(documentContent(src({ document: makeQuote(customer.id, sampleQuote()), organiser })).organiser).toBeNull();
  });
});

describe('the content of a cancellation invoice', () => {
  const original = { ...invoice(), issued: sampleIssued('RE-2026-0001') };
  const c = documentContent(src({ document: makeCancellation(original, '2026-11-05', newDocumentId()), number: 'RE-2026-0002' }));

  it('is a cancellation with its own number that names the invoice it cancels, without a due date', () => {
    expect(c.watermark).toBeNull();
    expect(c.title).toBe('Stornorechnung');
    expect(c.info.map((r) => `${r.label}: ${r.value}`)).toEqual([
      'Rechnungsnummer: RE-2026-0002',
      'Rechnungsdatum: 05.11.2026',
      'Leistungszeitraum: 01.10.2026 – 31.10.2026',
      'Storno zu: RE-2026-0001',
      'Kundennummer: K-1001',
      'Ihre E-Mail: einkauf@kunde.example',
      'Ihre Bestellnummer: PO-4711',
    ]);
  });

  it('has the lines and totals with the opposite sign and no payment request', () => {
    expect(c.table.rows[0]).toMatchObject({ quantity: '-12,5', price: '85,00 €', total: '-1.062,50 €' });
    expect(c.totals.at(-1)).toEqual({ label: 'Gesamtbetrag', value: '-1.585,38 €', grand: true });
    expect(c.notes).toEqual(['Diese Stornorechnung hebt die Rechnung RE-2026-0001 vom 31.10.2026 vollständig auf.']);
    expect(c.closing).toBe('');
    expect(c.meta.fileName).toBe('Stornorechnung_RE-2026-0002_Kunde-GmbH.pdf');
  });

  it('keeps the VAT note of the invoice', () => {
    const rc = { ...invoice({ taxTreatment: 'reverseCharge' }, inAustria), issued: sampleIssued('RE-2026-0001') };
    const c2 = documentContent(src({ document: makeCancellation(rc, '2026-11-05', newDocumentId()), customer: inAustria, number: 'RE-2026-0002' }));
    expect(c2.notes[0]).toBe('Steuerschuldnerschaft des Leistungsempfängers');
    expect(c2.notes.at(-1)).toBe('Diese Stornorechnung hebt die Rechnung RE-2026-0001 vom 31.10.2026 vollständig auf.');
  });
});

describe('the content of a quote', () => {
  it('a small business: no VAT, the note on § 19 UStG and the validity', () => {
    const small = sampleCompany({ tax: { taxNumber: '12/345/67890', vatId: '', vat: { kind: 'smallBusiness' }, business: { kind: 'freelance' } } });
    const quote = makeQuote(customer.id, sampleQuote());
    const c = documentContent({ company: small, document: quote, customer, account: small.bank.accounts[0] ?? null, organiser: null, lang: 'de', number: null });
    expect(c.title).toBe('Angebotsentwurf');
    expect(c.info.map((r) => r.label)).toEqual(['Angebotsnummer', 'Angebotsdatum', 'Gültig bis', 'Kundennummer', 'Ihre E-Mail']);
    expect(c.totals).toEqual([{ label: 'Gesamtbetrag', value: '1.362,50 €', grand: true }]);
    expect(c.notes).toEqual(['Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.', 'Dieses Angebot ist gültig bis zum 21.11.2026.']);
    expect(c.footer.columns[2]).toEqual(['Steuernummer 12/345/67890']);
  });

  it('a finalized quote has its number and no draft marks', () => {
    const quote = makeQuote(customer.id, sampleQuote());
    const c = documentContent({ company, document: quote, customer, account, organiser: null, lang: 'de', number: 'AN-2026-0001' });
    expect(c.watermark).toBeNull();
    expect(c.title).toBe('Angebot');
    expect(c.info[0]).toEqual({ label: 'Angebotsnummer', value: 'AN-2026-0001' });
    expect(c.runningHead).toBe('Angebot · Kunde GmbH');
    expect(c.meta).toMatchObject({ title: 'Angebot – AN-2026-0001 – Kunde GmbH – 22.10.2026', fileName: 'Angebot_AN-2026-0001_Kunde-GmbH.pdf' });
    expect(documentContent({ company, document: quote, customer, account, organiser: null, lang: 'en', number: 'AN-2026-0001' }).title).toBe('Quote');
  });

  it('a new version names the quote it replaces', () => {
    const version = makeQuote(customer.id, sampleQuote(), { id: newDocumentId(), number: 'AN-2026-0001', date: '2026-10-22', firstNumber: 'AN-2026-0001', version: 2 });
    const c = documentContent({ company, document: version, customer, account, organiser: null, lang: 'de', number: 'AN-2026-0001-2' });
    expect(c.info[0]).toEqual({ label: 'Angebotsnummer', value: 'AN-2026-0001-2' });
    expect(c.notes).toEqual(['Dieses Angebot ersetzt unser Angebot AN-2026-0001 vom 22.10.2026.', 'Dieses Angebot ist gültig bis zum 21.11.2026.']);
  });
});

describe('helpers', () => {
  it('the recipient of a person without address, and of a contact that is gone', () => {
    expect(recipientLines(makeContact(sampleContact({ kind: 'person', name: 'Bea Beispiel', nameLine2: '', contactPerson: '', address: null })), 'de')).toEqual(['Bea Beispiel']);
    expect(recipientLines(null, 'de')).toEqual([]);
  });

  it('file names keep letters and digits only', () => {
    expect(pdfFileName(['Rechnungsentwurf', '2026-10-31', 'Müller & Söhne / Köln'])).toBe('Rechnungsentwurf_2026-10-31_Müller-Söhne-Köln.pdf');
    expect(pdfFileName(['../..', '', '  '])).toBe('Dokument.pdf');
    expect(pdfFileName(['x'.repeat(100)])).toBe(`${'x'.repeat(60)}.pdf`);
  });
});

describe('the content of a discount (F23)', () => {
  it('a line shows its discount under the description; its total is the discounted amount', () => {
    const c = documentContent(src({ document: invoice({ lines: [sampleLine({ discount: { kind: 'percent', rate: basisPoints(1000) } })] }) }));
    expect(c.table.rows[0]).toMatchObject({ description: 'Rabatt 10 %', price: '85,00 €', total: '956,25 €' });
  });

  it('an amount discount of a line is shown as an amount', () => {
    const c = documentContent(src({ document: invoice({ lines: [sampleLine({ discount: { kind: 'amount', amount: cents(2000) } })] }) }));
    expect(c.table.rows[0]?.description).toBe('Rabatt 20,00 €');
  });

  it('the totals show the lines before the discount, the discount, and then the net amount per rate', () => {
    const c = documentContent(src({ document: invoice({ discount: { kind: 'percent', rate: basisPoints(1000) } }) }));
    expect(c.totals.map((t) => `${t.label}: ${t.value}${t.grand ? ' (grand)' : ''}`)).toEqual([
      'Summe Positionen: 1.362,50 €',
      'Rabatt: -136,25 €',
      'Summe netto: 1.226,25 €',
      'Umsatzsteuer 7 % auf 270,00 €: 18,90 €',
      'Umsatzsteuer 19 % auf 956,25 €: 181,69 €',
      'Gesamtbetrag: 1.426,84 € (grand)',
    ]);
  });

  it('a document without a discount shows no extra rows', () => {
    expect(documentContent(src({})).totals.map((t) => t.label)).not.toContain('Rabatt');
  });

  it('a quote with a discount says so in its totals too', () => {
    const q = makeQuote(customer.id, sampleQuote({ lines: [sampleLine({ quantity: quantity(2000), unitPrice: cents(8500) })], discount: { kind: 'amount', amount: cents(1500) } }));
    const c = documentContent(src({ document: q, number: null }));
    expect(c.totals.map((t) => t.value)).toEqual(['170,00 €', '-15,00 €', '155,00 €', '29,45 €', '184,45 €']);
  });
});

