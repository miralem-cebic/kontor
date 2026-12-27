// An issued invoice as an e-invoice (EN 16931 with the rules of XRechnung). It takes everything from the invoice and its
// snapshot, so the e-invoice says what the PDF says, also after the master data changed. So far only invoices that
// charge VAT at 19 % or 7 %; the other cases (small business, reverse charge, supplies abroad, cancellations) are refused
// until they are checked against the official rules as well (ADR 0005).

import { err, ok, type Result } from '../../data/result';
import type { Address } from '../check';
import { discountOff } from '../discount';
import { lineSubtotal, lineTotal, type DocumentLine } from '../document';
import { chargesVat, dueDate, invoiceTotals, type InvoiceContent, type IssuedInfo } from '../invoice';
import { negate, subtract, sum } from '../money';
import { hasValidLeitwegCheckDigits } from '../taxIds';
import type { DocumentAllowance, EInvoice, EInvoiceLine, LineDiscount } from './model';

/**
 * Why an invoice cannot be an XRechnung:
 * - `cancellation`: cancellation invoices are not supported yet.
 * - `vatCase`: the invoice charges no VAT, or has a line at 0 % (the reason would have to be stated, BR-E-10).
 * - `customerAddress`: post code and city of the customer (BR-DE-8, BR-DE-9).
 * - `leitwegId`: the check digits of the Leitweg-ID are wrong, so the invoice would not arrive.
 * - `customerEmail`: the electronic address of the customer (PEPPOL-EN16931-R010); not needed with a Leitweg-ID.
 * - `buyerReference`: no Leitweg-ID, order number or customer number to refer to (BR-DE-15).
 * - `ownEmail`, `ownPhone`: the contact of the company (BR-DE-6, BR-DE-7).
 */
export type EInvoiceProblem = 'cancellation' | 'vatCase' | 'customerAddress' | 'leitwegId' | 'customerEmail' | 'buyerReference' | 'ownEmail' | 'ownPhone';

/** The texts that depend on the language of the invoice */
export interface EInvoiceTexts {
  notes: readonly string[];
  discountReason: string;
}

export interface EInvoiceSource {
  content: InvoiceContent;
  issued: IssuedInfo;
  isCancellation: boolean;
}

const completeAddress = (a: Address | null): a is Address => !!a?.postalCode && !!a.city;

export function toEInvoice({ content, issued, isCancellation }: EInvoiceSource, texts: EInvoiceTexts): Result<EInvoice, EInvoiceProblem[]> {
  const { company, customer, account } = issued.snapshot;
  const { leitwegId } = content;
  const buyerReference = leitwegId || content.orderReference || customer.customerNumber;
  const withVat = chargesVat(content.taxTreatment, company.tax.vat.kind === 'smallBusiness') && content.lines.every((l) => l.vatRate > 0);

  const problems: EInvoiceProblem[] = [];
  if (isCancellation) problems.push('cancellation');
  if (!withVat) problems.push('vatCase');
  if (!completeAddress(customer.address)) problems.push('customerAddress');
  if (leitwegId && !hasValidLeitwegCheckDigits(leitwegId)) problems.push('leitwegId');
  if (!leitwegId && !customer.contact.email) problems.push('customerEmail');
  if (!buyerReference) problems.push('buyerReference');
  if (!company.contact.email) problems.push('ownEmail');
  if (!company.contact.phone) problems.push('ownPhone');
  if (problems.length > 0 || !completeAddress(customer.address)) return err(problems);

  const totals = invoiceTotals(content, false);
  const lines = content.lines.map(toLine);
  const allowances = documentAllowances(content, lines, totals.byRate);
  return ok({
    number: issued.number,
    date: content.date,
    dueDate: dueDate(content),
    buyerReference,
    orderReference: content.orderReference,
    invoicedObject: content.ticketNumber,
    notes: texts.notes,
    seller: {
      id: company.tax.vatId ? '' : company.tax.taxNumber,
      name: company.owner,
      tradingName: company.name === company.owner ? '' : company.name,
      address: company.address,
      phone: company.contact.phone,
      email: company.contact.email,
      electronicAddress: { scheme: 'EM', id: company.contact.email },
      vatId: company.tax.vatId,
      taxNumber: company.tax.taxNumber,
    },
    buyer: {
      id: customer.customerNumber,
      name: customer.name,
      addressLine2: customer.nameLine2,
      address: customer.address,
      contactPerson: customer.contactPerson,
      electronicAddress: leitwegId ? { scheme: '0204', id: leitwegId } : { scheme: 'EM', id: customer.contact.email },
      vatId: customer.vatId,
    },
    deliverTo: content.participant,
    service: content.service,
    account,
    discountReason: texts.discountReason,
    lines,
    allowances,
    vat: totals.byRate.map(({ rate, net, tax }) => ({ rate, taxable: net, tax })),
    totals: { lines: sum(lines.map((l) => l.net)), allowances: sum(allowances.map((a) => a.amount)), net: totals.net, tax: totals.tax, gross: totals.gross },
  });
}

const toLine = (l: DocumentLine, index: number): EInvoiceLine => ({
  id: String(index + 1),
  name: l.name,
  description: l.description,
  quantity: l.quantity,
  unit: l.unit,
  unitPrice: l.unitPrice,
  discount: lineDiscount(l),
  net: lineTotal(l),
  rate: l.vatRate,
});

function lineDiscount(l: DocumentLine): LineDiscount | null {
  const base = lineSubtotal(l);
  const off = discountOff(base, l.discount);
  if (off === 0) return null;
  const charge = off < 0;
  const positive = (value: typeof base) => (charge ? negate(value) : value);
  return { charge, amount: positive(off), percent: l.discount.kind === 'percent' ? { rate: l.discount.rate, base: positive(base) } : null };
}

/**
 * The discount of the document per VAT rate: what the lines of the rate add up to, less what is taxed at the rate. It is
 * never negative, because the lines of a rate never add up to less than zero (`hasNegativeRate`).
 */
function documentAllowances(content: InvoiceContent, lines: readonly EInvoiceLine[], byRate: ReturnType<typeof invoiceTotals>['byRate']): DocumentAllowance[] {
  const { discount } = content;
  return byRate
    .map(({ rate, net }): DocumentAllowance => {
      const base = sum(lines.filter((l) => l.rate === rate).map((l) => l.net));
      return { amount: subtract(base, net), percent: discount.kind === 'percent' ? { rate: discount.rate, base } : null, rate };
    })
    .filter((a) => a.amount !== 0);
}
