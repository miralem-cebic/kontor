// Issued invoices for the e-invoice: what kontor makes of them is checked in tests/unit/eInvoice.test.ts, and the XML
// of every case is checked against the official XRechnung rules in tests/einvoice/kosit.test.ts. A case is offered to
// the user only once it passes there (ADR 0005).

import { makeInvoice } from '../../../src/data/schema';
import { newAccountId, newContactId } from '../../../src/data/ids';
import type { InvoiceFile } from '../../../src/data/types';
import type { InvoiceContent, IssueSnapshot } from '../../../src/domain/invoice';
import { basisPoints, cents, quantity } from '../../../src/domain/money';
import { sampleContact, sampleInvoice, sampleIssued, sampleLine, sampleProfile } from '../../unit/fixtures';

export type IssuedInvoice = InvoiceFile & { issued: NonNullable<InvoiceFile['issued']> };

/** An issued invoice with the sample master data; `content` and `snapshot` change parts of it */
export function issuedInvoice(content: Partial<InvoiceContent> = {}, snapshot: Partial<IssueSnapshot> = {}): IssuedInvoice {
  const issued = sampleIssued();
  return { ...makeInvoice(newContactId(), newAccountId(), sampleInvoice(content), null), issued: { ...issued, snapshot: { ...issued.snapshot, ...snapshot } } };
}

const reduced = basisPoints(700);

export const E_INVOICE_CASES: readonly { name: string; invoice: () => IssuedInvoice }[] = [
  { name: 'two-rates', invoice: () => issuedInvoice() },
  { name: 'one-rate-19', invoice: () => issuedInvoice({ lines: [sampleLine()], service: { kind: 'date', date: '2026-10-30' } }) },
  { name: 'one-rate-7', invoice: () => issuedInvoice({ lines: [sampleLine({ vatRate: reduced })] }) },
  {
    // half cents in the lines and in the VAT: 3 × 0.333 × 0.99 €, and 7 % of 0.50 €
    name: 'rounding',
    invoice: () =>
      issuedInvoice({
        lines: [
          ...Array.from({ length: 3 }, () => sampleLine({ quantity: quantity(333), unitPrice: cents(99) })),
          sampleLine({ quantity: quantity(1000), unitPrice: cents(50), vatRate: reduced }),
        ],
      }),
  },
  {
    name: 'discounts-percent',
    invoice: () =>
      issuedInvoice({
        lines: [
          sampleLine({ quantity: quantity(1_333), unitPrice: cents(9_999), discount: { kind: 'percent', rate: basisPoints(750) } }),
          sampleLine({ vatRate: reduced, discount: { kind: 'amount', amount: cents(1_234) } }),
        ],
        discount: { kind: 'percent', rate: basisPoints(333) },
      }),
  },
  { name: 'discount-amount-over-two-rates', invoice: () => issuedInvoice({ discount: { kind: 'amount', amount: cents(10_001) } }) },
  {
    // a deduction with a discount: the discount lowers the deduction, which is a charge in the e-invoice
    name: 'deduction-line',
    invoice: () => issuedInvoice({ lines: [sampleLine(), sampleLine({ name: 'Gutschrift Vorarbeit', quantity: quantity(-1000), unitPrice: cents(10_000), discount: { kind: 'percent', rate: basisPoints(1000) } })] }),
  },
  {
    name: 'public-buyer',
    invoice: () => issuedInvoice({ leitwegId: '04011000-12345-03' }, { customer: sampleContact({ name: 'Stadt Bremen', vatId: '', contact: { email: '', phone: '' } }) }),
  },
  {
    name: 'private-person-tax-number-only',
    invoice: () =>
      issuedInvoice(
        { orderReference: '' },
        {
          company: sampleProfile({ tax: { ...sampleProfile().tax, vatId: '' } }),
          customer: sampleContact({ kind: 'person', name: 'Max Muster', nameLine2: '', contactPerson: '', vatId: '', orderReference: '' }),
        },
      ),
  },
  { name: 'paypal', invoice: () => issuedInvoice({}, { account: { kind: 'paypal', name: 'PayPal', email: 'erika@example.com' } }) },
  {
    name: 'event-with-organiser-and-markup',
    invoice: () =>
      issuedInvoice(
        {
          service: { kind: 'date', date: '2026-10-30' },
          serviceTime: { start: '09:00', end: '16:00' },
          serviceLocation: 'Köln, Halle 3',
          ticketNumber: 'T-42',
          participant: 'Mia <Muster> & Co.',
          introText: 'Sehr geehrte Damen und Herren,\n"wie besprochen" <b>…</b>',
          lines: [sampleLine({ name: 'Ticket & Tee', description: 'Zeile 1\nZeile 2', unit: 'H87', quantity: quantity(2000) })],
        },
        { organiser: sampleContact({ name: 'Verein e. V.', nameLine2: '' }) },
      ),
  },
  { name: 'english', invoice: () => issuedInvoice({ service: { kind: 'date', date: '2026-10-30' }, serviceTime: { start: '09:00', end: '' } }, { customer: sampleContact({ language: 'en' }) }) },
];
