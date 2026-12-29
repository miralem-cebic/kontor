// Issued invoices for the e-invoice: what kontor makes of them is checked in tests/unit/eInvoice.test.ts, and the XML
// of every case is checked against the official XRechnung rules in tests/einvoice/kosit.test.ts. A case is offered to
// the user only once it passes there (ADR 0005).

import { makeInvoice } from '../../../src/data/schema';
import { newAccountId, newContactId } from '../../../src/data/ids';
import type { InvoiceFile } from '../../../src/data/types';
import { cancellationContent, type InvoiceContent, type IssueSnapshot } from '../../../src/domain/invoice';
import { basisPoints, cents, quantity } from '../../../src/domain/money';
import { sampleContact, sampleInvoice, sampleIssued, sampleLine, sampleProfile } from '../../unit/fixtures';

export type IssuedInvoice = InvoiceFile & { issued: NonNullable<InvoiceFile['issued']> };

/** An issued invoice with the sample master data; `content` and `snapshot` change parts of it */
export function issuedInvoice(content: Partial<InvoiceContent> = {}, snapshot: Partial<IssueSnapshot> = {}): IssuedInvoice {
  const issued = sampleIssued();
  return { ...makeInvoice(newContactId(), newAccountId(), sampleInvoice(content), null), issued: { ...issued, snapshot: { ...issued.snapshot, ...snapshot } } };
}

/** The cancellation of an issued invoice, with the number after it */
export const cancellationInvoice = (original: IssuedInvoice): IssuedInvoice => ({
  ...original,
  ...cancellationContent(original, '2026-11-05'),
  issued: { ...original.issued, number: 'RE-2026-0002' },
  cancels: { id: original.id, number: original.issued.number, date: original.date },
});

const reduced = basisPoints(700);
const smallBusiness = sampleProfile({ tax: { ...sampleProfile().tax, vatId: '', vat: { kind: 'smallBusiness' } } });
const austrian = sampleContact({ name: 'Kunde GmbH', address: { street: 'Ring 1', postalCode: '1010', city: 'Wien', country: 'AT' }, vatId: 'ATU12345678' });
const swiss = sampleContact({ address: { street: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH' }, vatId: '' });
const discounted = { lines: [sampleLine({ discount: { kind: 'percent', rate: basisPoints(1000) } }), sampleLine({ vatRate: reduced })], discount: { kind: 'amount', amount: cents(10_001) } } as const satisfies Partial<InvoiceContent>;

export const E_INVOICE_CASES: readonly { name: string; invoice: () => IssuedInvoice }[] = [
  { name: 'two-rates', invoice: () => issuedInvoice() },
  {
    name: 'line-groups',
    invoice: () =>
      issuedInvoice({
        lines: [
          sampleLine({ group: 'Material', discount: { kind: 'percent', rate: basisPoints(1000) } }),
          sampleLine({ group: 'Material', vatRate: reduced }),
          sampleLine({ group: 'Arbeitslohn' }),
          sampleLine({ name: 'Anfahrt' }),
        ],
        discount: { kind: 'percent', rate: basisPoints(500) },
      }),
  },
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
  { name: 'small-business', invoice: () => issuedInvoice({}, { company: smallBusiness }) },
  { name: 'small-business-with-vat-id-and-discount', invoice: () => issuedInvoice({ ...discounted }, { company: sampleProfile({ tax: { ...smallBusiness.tax, vatId: 'DE136695976' } }) }) },
  { name: 'reverse-charge-eu', invoice: () => issuedInvoice({ taxTreatment: 'reverseCharge' }, { customer: austrian }) },
  { name: 'reverse-charge-germany', invoice: () => issuedInvoice({ taxTreatment: 'reverseCharge', ...discounted }) },
  { name: 'intra-community-supply', invoice: () => issuedInvoice({ taxTreatment: 'intraCommunitySupply', service: { kind: 'date', date: '2026-10-30' } }, { customer: austrian }) },
  { name: 'not-taxable', invoice: () => issuedInvoice({ taxTreatment: 'notTaxable', ...discounted }, { customer: swiss }) },
  { name: 'not-taxable-small-business', invoice: () => issuedInvoice({ taxTreatment: 'notTaxable' }, { company: smallBusiness, customer: swiss }) },
  { name: 'cancellation', invoice: () => cancellationInvoice(issuedInvoice()) },
  { name: 'cancellation-with-discounts', invoice: () => cancellationInvoice(issuedInvoice({ ...discounted })) },
  { name: 'cancellation-small-business', invoice: () => cancellationInvoice(issuedInvoice({}, { company: smallBusiness })) },
];
