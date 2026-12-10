// The rows of the invoice list (#89): the customer, the gross amount and the payment status of every invoice, worked out
// once when the invoices, contacts, payments or the day change, not again for each filter button on every keystroke.

import type { ContactId, PaymentId } from '../data/ids';
import type { ContactFile, InvoiceFile, PaymentFile } from '../data/types';
import { dueDate, invoiceMatches, invoiceTotals } from '../domain/invoice';
import type { Cents } from '../domain/money';
import { isOverdue, paidAmount, paymentStateOf, type PaymentState } from '../domain/payment';

export type StatusFilter = 'all' | 'drafts' | 'issued' | 'open' | 'overdue';
export const STATUS_FILTERS: readonly StatusFilter[] = ['all', 'drafts', 'issued', 'open', 'overdue'];

/** The payment state of an issued invoice and whether it is overdue */
export interface PaymentStatus {
  state: PaymentState;
  overdue: boolean;
}

export interface InvoiceRow {
  invoice: InvoiceFile;
  /** The customer it was issued to, or the current name of the customer of a draft */
  customerName: string;
  gross: Cents;
  /** A cancellation invoice cancels it */
  cancelled: boolean;
  /** null for drafts and for cancellation invoices */
  status: PaymentStatus | null;
}

/**
 * One row per invoice, in the order given. An issued invoice keeps the customer and the VAT scheme it was issued with;
 * a draft has those of today (`smallBusiness`).
 */
export function invoiceRows(
  invoices: readonly InvoiceFile[],
  contacts: ReadonlyMap<ContactId, ContactFile>,
  payments: ReadonlyMap<PaymentId, PaymentFile>,
  smallBusiness: boolean,
  today: string,
): InvoiceRow[] {
  const cancelledIds = new Set(invoices.flatMap((inv) => (inv.cancels ? [inv.cancels.id] : [])));
  const byInvoice = new Map<string, PaymentFile[]>();
  for (const p of payments.values()) {
    const group = byInvoice.get(p.invoiceId);
    if (group) group.push(p);
    else byInvoice.set(p.invoiceId, [p]);
  }
  return invoices.map((invoice) => {
    const gross = invoiceTotals(invoice, invoice.issued ? invoice.issued.snapshot.company.tax.vat.kind === 'smallBusiness' : smallBusiness).gross;
    const cancelled = cancelledIds.has(invoice.id);
    let status: PaymentStatus | null = null;
    if (invoice.issued && !invoice.cancels) {
      const paid = paidAmount(byInvoice.get(invoice.id) ?? []);
      status = { state: paymentStateOf({ gross, paid, cancelled }), overdue: isOverdue({ gross, paid, due: dueDate(invoice), today, cancelled }) };
    }
    const customerName = invoice.issued?.snapshot.customer.name ?? contacts.get(invoice.customerId)?.name ?? '';
    return { invoice, customerName, gross, cancelled, status };
  });
}

/** Does the row belong to the status filter? */
export function inFilter(row: InvoiceRow, filter: StatusFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'drafts':
      return !row.invoice.issued;
    case 'issued':
      return row.invoice.issued !== null;
    case 'open':
      return row.status !== null && (row.status.state === 'open' || row.status.state === 'partlyPaid');
    case 'overdue':
      return row.status?.overdue === true;
  }
}

/** The number of rows of every status filter, in one pass */
export function filterCounts(rows: readonly InvoiceRow[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = { all: 0, drafts: 0, issued: 0, open: 0, overdue: 0 };
  for (const row of rows) for (const f of STATUS_FILTERS) if (inFilter(row, f)) counts[f]++;
  return counts;
}

/** The search of the list: customer, subject or invoice number */
export function rowMatches(row: InvoiceRow, query: string): boolean {
  return invoiceMatches(row.invoice, row.customerName, query) || (row.invoice.issued?.number.toLowerCase().includes(query.trim().toLowerCase()) ?? false);
}
