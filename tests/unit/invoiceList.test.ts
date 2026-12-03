import { describe, expect, it } from 'vitest';
import { filterCounts, inFilter, invoiceRows, rowMatches, STATUS_FILTERS, type InvoiceRow } from '../../src/app/invoiceList';
import { brandId, type ContactId, type PaymentId } from '../../src/data/ids';
import { makeContact, makeInvoice, makePayment } from '../../src/data/schema';
import type { ContactFile, InvoiceFile, PaymentFile } from '../../src/data/types';
import { cents } from '../../src/domain/money';
import { sampleCompany, sampleContact, sampleInvoice, sampleIssued } from './fixtures';

const company = sampleCompany();
const ACCOUNT_ID = company.bank.defaultAccountId;
const customer = makeContact(sampleContact());
const contacts = new Map<ContactId, ContactFile>([[customer.id, customer]]);
const TODAY = '2026-12-01';

const draft = (over: Parameters<typeof sampleInvoice>[0] = {}): InvoiceFile => makeInvoice(customer.id, ACCOUNT_ID, sampleInvoice(over), null);
const issued = (number: string, over: Parameters<typeof sampleInvoice>[0] = {}): InvoiceFile => ({ ...draft(over), id: brandId<'DocumentId'>(crypto.randomUUID()), issued: sampleIssued(number) });
const payment = (inv: InvoiceFile, amount: number): PaymentFile => makePayment(inv.id, { date: '2026-11-05', amount: cents(amount), accountId: ACCOUNT_ID, note: '' });
const paymentsOf = (...ps: PaymentFile[]) => new Map<PaymentId, PaymentFile>(ps.map((p) => [p.id, p]));
const rowOf = (rows: InvoiceRow[], inv: InvoiceFile) => rows.find((r) => r.invoice.id === inv.id);

describe('the rows of the invoice list (#89)', () => {
  const open = issued('RE-1');
  const paid = issued('RE-2');
  const partly = issued('RE-3');
  const cancelledOne = issued('RE-4');
  const cancellation: InvoiceFile = { ...issued('RE-5'), cancels: { id: cancelledOne.id, number: 'RE-4', date: cancelledOne.date } };
  const notDue = issued('RE-6', { date: '2026-11-30' });
  const aDraft = draft({ subject: 'Entwurf Logo' });
  const invoices = [open, paid, partly, cancelledOne, cancellation, notDue, aDraft];

  const gross = invoiceRows([paid], contacts, new Map(), false, TODAY)[0]?.gross ?? 0;
  const payments = paymentsOf(payment(paid, gross), payment(partly, 1_000));
  const rows = invoiceRows(invoices, contacts, payments, false, TODAY);

  it('has the gross amount, the customer and the payment status of every invoice', () => {
    expect(rows.map((r) => r.invoice.id)).toEqual(invoices.map((i) => i.id));
    expect(gross).toBeGreaterThan(0);
    expect(rowOf(rows, open)).toMatchObject({ customerName: 'Kunde GmbH', gross, cancelled: false, status: { state: 'open', overdue: true } });
    expect(rowOf(rows, paid)?.status).toEqual({ state: 'paid', overdue: false });
    expect(rowOf(rows, partly)?.status).toEqual({ state: 'partlyPaid', overdue: true });
    expect(rowOf(rows, cancelledOne)).toMatchObject({ cancelled: true, status: { state: 'cancelled', overdue: false } });
    // a cancellation invoice and a draft have no payment status
    expect(rowOf(rows, cancellation)?.status).toBeNull();
    expect(rowOf(rows, aDraft)?.status).toBeNull();
    // due in 14 days from 30 November: not yet overdue
    expect(rowOf(rows, notDue)?.status).toEqual({ state: 'open', overdue: false });
  });

  it('counts the rows of every status filter in one pass, as the filters show them', () => {
    const counts = filterCounts(rows);
    for (const f of STATUS_FILTERS) expect(counts[f], f).toBe(rows.filter((r) => inFilter(r, f)).length);
    expect(counts).toEqual({ all: 7, drafts: 1, issued: 6, open: 3, overdue: 2 });
  });

  it('finds an invoice by customer, subject or number', () => {
    const match = (q: string) => rows.filter((r) => rowMatches(r, q)).map((r) => r.invoice.id);
    expect(match('')).toHaveLength(7);
    expect(match('kunde')).toHaveLength(7);
    expect(match('logo')).toEqual([aDraft.id]);
    expect(match(' re-3 ')).toEqual([partly.id]);
    expect(match('nichts')).toEqual([]);
  });

  it('keeps the customer and the VAT scheme an invoice was issued with', () => {
    const renamed = new Map<ContactId, ContactFile>([[customer.id, { ...customer, name: 'Neuer Name AG' }]]);
    const [issuedRow, draftRow] = invoiceRows([open, aDraft], renamed, new Map(), true, TODAY);
    expect(issuedRow?.customerName).toBe('Kunde GmbH');
    expect(issuedRow?.gross).toBe(gross);
    // a draft of a small business has no VAT
    expect(draftRow?.customerName).toBe('Neuer Name AG');
    expect(draftRow?.gross).toBeLessThan(gross);
  });
});
