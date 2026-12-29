// An issued invoice or cancellation as an e-invoice (EN 16931 with the rules of XRechnung). It takes everything from the
// invoice and its snapshot, so the e-invoice says what the PDF says, also after the master data changed.

import { err, ok, type Result } from '../../data/result';
import type { Address } from '../check';
import type { CompanyProfile } from '../company';
import type { ContactProfile } from '../contact';
import { discountOff } from '../discount';
import { lineSubtotal, lineTotal, type DocumentLine } from '../document';
import { dueDate, invoiceTotals, vatNote, type InvoiceContent, type IssuedInfo, type VatNote } from '../invoice';
import { documentBlocks } from '../lineGroups';
import { negate, subtract, sum, type Cents } from '../money';
import { hasValidLeitwegCheckDigits } from '../taxIds';
import { ZERO_RATE } from '../vat';
import type { DocumentAllowance, EInvoice, EInvoiceLine, PrecedingInvoice, Reduction, VatCategory } from './model';

/**
 * Why an invoice cannot be an XRechnung:
 * - `zeroRate`: a line at 0 % in an invoice with VAT (the reason would have to be stated per line, BR-E-10).
 * - `customerAddress`: post code and city of the customer (BR-DE-8, BR-DE-9).
 * - `customerVatId`: the VAT ID of the customer, when it owes the VAT or gets a tax-free supply (BR-AE-02, BR-IC-02). For
 *   reverse charge within Germany the law does not ask for it, so the invoice can still be issued as a PDF.
 * - `leitwegId`: the check digits of the Leitweg-ID are wrong, so the invoice would not arrive.
 * - `customerEmail`: the electronic address of the customer (PEPPOL-EN16931-R010); not needed with a Leitweg-ID.
 * - `buyerReference`: no Leitweg-ID, order number or customer number to refer to (BR-DE-15).
 * - `ownEmail`, `ownPhone`: the contact of the company (BR-DE-6, BR-DE-7).
 */
export type EInvoiceProblem = 'zeroRate' | 'customerAddress' | 'customerVatId' | 'leitwegId' | 'customerEmail' | 'buyerReference' | 'ownEmail' | 'ownPhone';

/** What decides whether an invoice can be an XRechnung: known for a draft as well */
export interface EInvoiceFacts {
  content: Pick<InvoiceContent, 'taxTreatment' | 'leitwegId' | 'orderReference'> & { lines: readonly Pick<DocumentLine, 'vatRate'>[] };
  company: Pick<CompanyProfile, 'contact' | 'tax'>;
  customer: Pick<ContactProfile, 'address' | 'contact' | 'customerNumber' | 'vatId'>;
}

/** The texts that depend on the language of the invoice */
export interface EInvoiceTexts {
  notes: readonly string[];
  discountReason: string;
  /** Why the invoice charges no VAT, as the PDF says it; empty when it charges VAT */
  vatNote: string;
}

export interface EInvoiceSource {
  content: InvoiceContent;
  issued: Pick<IssuedInfo, 'number' | 'snapshot'>;
  /** The invoice a cancellation cancels; null for an invoice */
  cancels: PrecedingInvoice | null;
}

const noteOf = (content: Pick<InvoiceContent, 'taxTreatment'>, company: Pick<CompanyProfile, 'tax'>): VatNote | null => vatNote(content.taxTreatment, company.tax.vat.kind === 'smallBusiness');

const completeAddress = (a: Address | null): a is Address => !!a?.postalCode && !!a.city;

/** BT-10: the Leitweg-ID of a public buyer, otherwise what the customer knows the order or itself by */
const buyerReferenceOf = ({ content, customer }: EInvoiceFacts): string => content.leitwegId || content.orderReference || customer.customerNumber;

/** The problems in the order of the form; none means that the invoice can be an XRechnung */
export function eInvoiceProblems(f: EInvoiceFacts): EInvoiceProblem[] {
  const { content, company, customer } = f;
  const note = noteOf(content, company);
  const problems: EInvoiceProblem[] = [];
  if (!note && content.lines.some((l) => l.vatRate === ZERO_RATE)) problems.push('zeroRate');
  if (!completeAddress(customer.address)) problems.push('customerAddress');
  if ((note === 'reverseCharge' || note === 'intraCommunitySupply') && !customer.vatId) problems.push('customerVatId');
  if (content.leitwegId && !hasValidLeitwegCheckDigits(content.leitwegId)) problems.push('leitwegId');
  if (!content.leitwegId && !customer.contact.email) problems.push('customerEmail');
  if (!buyerReferenceOf(f)) problems.push('buyerReference');
  if (!company.contact.email) problems.push('ownEmail');
  if (!company.contact.phone) problems.push('ownPhone');
  return problems;
}

/** The VAT category (UNTDID 5305) with the code of its exemption reason (VATEX) */
function categoryOf(note: VatNote | null, reason: string): VatCategory {
  switch (note) {
    case null:
      return { code: 'S', reason: '', reasonCode: '' };
    case 'smallBusiness':
      return { code: 'E', reason, reasonCode: '' };
    case 'reverseCharge':
      return { code: 'AE', reason, reasonCode: 'VATEX-EU-AE' };
    case 'intraCommunitySupply':
      return { code: 'K', reason, reasonCode: 'VATEX-EU-IC' };
    case 'notTaxable':
      return { code: 'O', reason, reasonCode: 'VATEX-EU-O' };
  }
}

export function toEInvoice({ content, issued, cancels }: EInvoiceSource, texts: EInvoiceTexts): Result<EInvoice, EInvoiceProblem[]> {
  const { company, customer, account } = issued.snapshot;
  const facts: EInvoiceFacts = { content, company, customer };
  const problems = eInvoiceProblems(facts);
  const { address } = customer;
  if (problems.length > 0 || !address) return err(problems);

  const note = noteOf(content, company);
  const vatCategory = categoryOf(note, texts.vatNote);
  const { taxNumber } = company.tax;
  // a supply outside the scope of VAT must not name the VAT IDs (BR-O-02)
  const withVatIds = vatCategory.code !== 'O';
  const vatId = withVatIds ? company.tax.vatId : '';
  const { leitwegId } = content;

  const totals = invoiceTotals(content, company.tax.vat.kind === 'smallBusiness');
  const lines = documentBlocks(content.lines).flatMap((b) => b.lines.map(({ line, pos }) => toLine(line, pos, note !== null)));
  const allowances = documentAllowances(content, lines, totals.byRate);
  const sumOf = (charge: boolean): Cents => sum(allowances.filter((a) => a.charge === charge).map((a) => a.amount));
  return ok({
    number: issued.number,
    date: content.date,
    precedingInvoice: cancels && { number: cancels.number, date: cancels.date },
    // a cancellation asks for no payment
    dueDate: cancels ? null : dueDate(content),
    buyerReference: buyerReferenceOf(facts),
    orderReference: content.orderReference,
    invoicedObject: content.ticketNumber,
    notes: texts.notes,
    seller: {
      id: vatId ? '' : taxNumber || company.tax.vatId,
      name: company.owner,
      tradingName: company.name === company.owner ? '' : company.name,
      address: company.address,
      phone: company.contact.phone,
      email: company.contact.email,
      electronicAddress: { scheme: 'EM', id: company.contact.email },
      vatId,
      taxNumber,
    },
    buyer: {
      id: customer.customerNumber,
      name: customer.name,
      addressLine2: customer.nameLine2,
      address,
      contactPerson: customer.contactPerson,
      electronicAddress: leitwegId ? { scheme: '0204', id: leitwegId } : { scheme: 'EM', id: customer.contact.email },
      vatId: withVatIds ? customer.vatId : '',
    },
    // an intra-community supply has to say where the goods go (BR-IC-12); kontor knows the address of the customer
    deliverTo: { name: content.participant, address: note === 'intraCommunitySupply' ? address : null },
    service: content.service,
    account,
    discountReason: texts.discountReason,
    vatCategory,
    lines,
    allowances,
    vat: totals.byRate.map(({ rate, net, tax }) => ({ rate, taxable: net, tax })),
    totals: { lines: sum(lines.map((l) => l.net)), allowances: sumOf(false), charges: sumOf(true), net: totals.net, tax: totals.tax, gross: totals.gross },
  });
}

/**
 * What a discount takes off `base`. The amounts of an allowance are never negative: a discount on a negative amount (a
 * deduction, a cancellation) raises it, so it is a charge.
 */
function reduction(base: Cents, off: Cents, percent: { rate: DocumentAllowance['rate'] } | null): Reduction {
  const charge = off < 0;
  const positive = (value: Cents): Cents => (charge ? negate(value) : value);
  return { charge, amount: positive(off), percent: percent && { rate: percent.rate, base: positive(base) } };
}

function toLine(l: DocumentLine, pos: string, withoutVat: boolean): EInvoiceLine {
  const base = lineSubtotal(l);
  const off = discountOff(base, l.discount);
  return {
    id: pos,
    note: l.group,
    name: l.name,
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    discount: off === 0 ? null : reduction(base, off, l.discount.kind === 'percent' ? l.discount : null),
    net: lineTotal(l),
    rate: withoutVat ? ZERO_RATE : l.vatRate,
  };
}

/** The discount of the document per VAT rate: what the lines of the rate add up to, less what is taxed at the rate */
function documentAllowances(content: InvoiceContent, lines: readonly EInvoiceLine[], byRate: ReturnType<typeof invoiceTotals>['byRate']): DocumentAllowance[] {
  const { discount } = content;
  return byRate
    .map(({ rate, net }): DocumentAllowance => {
      const base = sum(lines.filter((l) => l.rate === rate).map((l) => l.net));
      return { ...reduction(base, subtract(base, net), discount.kind === 'percent' ? discount : null), rate };
    })
    .filter((a) => a.amount !== 0);
}
