// File formats of the company folder (see DEVELOPMENT.md, "Data format").

import type { AccountDetails } from '../domain/bankAccount';
import type { SendChannel, SendKind } from '../domain/sending';
import type { CompanyProfile } from '../domain/company';
import type { ContactProfile } from '../domain/contact';
import type { ExpenseProfile } from '../domain/expense';
import type { PayoutProfile } from '../domain/payout';
import type { Receipt } from '../domain/receipt';
import type { InvoiceContent, IssuedInfo } from '../domain/invoice';
import type { ItemProfile } from '../domain/item';
import type { Cents } from '../domain/money';
import type { Debtor, DunningLevel } from '../domain/dunning';
import type { PaymentContent } from '../domain/payment';
import type { QuoteDecision } from '../domain/quoteStatus';
import type { QuoteContent } from '../domain/quote';
import { keysOf, type AccountId, type CompanyId, type ContactId, type DocumentId, type DunningId, type ExpenseId, type ImportBatchId, type ItemId, type PaymentId, type PayoutId, type QuoteStatusId } from './ids';

/**
 * An account in company.json. Payments will refer to it by its ID, so removing it is a soft delete: it stays in
 * the list, hidden in the app.
 */
export type BankAccount = AccountDetails & { id: AccountId; deletedAt: string | null };

/**
 * company.json `bank`: the accounts and the default for new invoices, which is always an active account.
 * The whole list is one mergeable field: when two devices change accounts at the same time, the later change wins.
 */
export interface Banking {
  defaultAccountId: AccountId;
  accounts: readonly BankAccount[];
}

export type MergeableField = keyof CompanyProfile | 'bank';

/**
 * Fields that are merged one by one when two devices changed company.json: the newer `fieldUpdatedAt` wins.
 * Every field of the profile is listed; the compiler fails when a new profile field is missing here.
 */
const MERGEABLE: Record<MergeableField, true> = {
  name: true,
  owner: true,
  address: true,
  contact: true,
  logo: true,
  tax: true,
  bank: true,
  invoiceDefaults: true,
};
export const MERGEABLE_FIELDS = keysOf(MERGEABLE);

/** company.json */
export interface CompanyFile extends CompanyProfile {
  schemaVersion: number;
  id: CompanyId;
  bank: Banking;
  createdAt: string;
  /** Time of the last change per field; set by every change (store/appStore.ts) */
  fieldUpdatedAt: Partial<Record<MergeableField, string>>;
}

/** Contact fields merged one by one; `deletedAt` is one of them, so a deletion survives edits made elsewhere. */
const CONTACT_MERGEABLE: Record<keyof ContactProfile | 'deletedAt', true> = {
  kind: true,
  roles: true,
  name: true,
  nameLine2: true,
  contactPerson: true,
  customerNumber: true,
  address: true,
  contact: true,
  vatId: true,
  leitwegId: true,
  orderReference: true,
  paymentTermDays: true,
  language: true,
  notes: true,
  deletedAt: true,
};
export const CONTACT_MERGEABLE_FIELDS = keysOf(CONTACT_MERGEABLE);
export type ContactMergeableField = keyof ContactProfile | 'deletedAt';

/** contacts/<id>.json */
export interface ContactFile extends ContactProfile {
  schemaVersion: number;
  id: ContactId;
  /** The import this contact came from; null when it was typed in. Set once, never changed. */
  importBatchId: ImportBatchId | null;
  createdAt: string;
  /** Soft delete: a deleted contact stays in its file and is hidden in the app */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<ContactMergeableField, string>>;
}

/** Item fields merged one by one; like contacts, a deletion survives edits made elsewhere */
const ITEM_MERGEABLE: Record<keyof ItemProfile | 'deletedAt', true> = {
  number: true,
  name: true,
  description: true,
  unit: true,
  netPrice: true,
  vatRate: true,
  deletedAt: true,
};
export const ITEM_MERGEABLE_FIELDS = keysOf(ITEM_MERGEABLE);
export type ItemMergeableField = keyof ItemProfile | 'deletedAt';

/** items/<id>.json: an item or service of the catalogue */
export interface ItemFile extends ItemProfile {
  schemaVersion: number;
  id: ItemId;
  /** The import this item came from; null when it was typed in. Set once, never changed. */
  importBatchId: ImportBatchId | null;
  createdAt: string;
  /** Soft delete: a deleted item stays in its file and is hidden in the app */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<ItemMergeableField, string>>;
}

/** Quote fields merged one by one. The lines are one field: the later change of the lines wins as a whole. */
const QUOTE_MERGEABLE: Record<QuoteMergeableField, true> = {
  customerId: true,
  date: true,
  validUntil: true,
  subject: true,
  introText: true,
  closingText: true,
  lines: true,
  groupTotalsOnly: true,
  discount: true,
  deletedAt: true,
};
export const QUOTE_MERGEABLE_FIELDS = keysOf(QUOTE_MERGEABLE);
export type QuoteMergeableField = keyof QuoteContent | 'customerId' | 'deletedAt';

/**
 * The finalized quote a new version replaces (F22), with its number and date, so that the version says by itself what
 * it replaces. A version is numbered with the first number of the quote and its version: versionNumber(firstNumber,
 * version), for example "AN-2026-0012-2".
 */
export interface RevisedQuote {
  id: DocumentId;
  number: string;
  /** The date of the replaced quote */
  date: string;
  /** The number of the first version of the quote */
  firstNumber: string;
  /** 2 for the first change */
  version: number;
}

/** documents/<id>.json with `kind: 'quote'`: a quote, a draft until it is finalized ("Angebot abschließen") */
export interface QuoteFile extends QuoteContent {
  schemaVersion: number;
  id: DocumentId;
  kind: 'quote';
  /** The customer; the draft shows the contact's current data, a finalized quote its snapshot */
  customerId: ContactId;
  /**
   * null for a draft. Finalizing gives the quote its number from the quote range, a snapshot of the master data and
   * its PDF in documents/quotes/; like an issued invoice it never changes again (ADR 0004). Not a mergeable field.
   */
  issued: IssuedInfo | null;
  /** For a new version: the finalized quote it replaces; null for a first version. Not a mergeable field: it never changes. */
  revises: RevisedQuote | null;
  createdAt: string;
  /** Soft delete: a deleted draft stays in its file and is hidden in the app */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<QuoteMergeableField, string>>;
}

/** Invoice fields merged one by one; like a quote, the lines are one field. The quote it came from does not change. */
const INVOICE_MERGEABLE: Record<InvoiceMergeableField, true> = {
  customerId: true,
  accountId: true,
  organiserId: true,
  date: true,
  service: true,
  serviceTime: true,
  serviceLocation: true,
  ticketNumber: true,
  participant: true,
  paymentTermDays: true,
  taxTreatment: true,
  orderReference: true,
  leitwegId: true,
  subject: true,
  introText: true,
  closingText: true,
  lines: true,
  discount: true,
  deletedAt: true,
};
export const INVOICE_MERGEABLE_FIELDS = keysOf(INVOICE_MERGEABLE);
export type InvoiceMergeableField = keyof InvoiceContent | 'customerId' | 'accountId' | 'organiserId' | 'deletedAt';

/** The invoice a cancellation cancels, with its number and date, so that the cancellation says what it cancels by itself */
export interface CancelledInvoice {
  id: DocumentId;
  number: string;
  /** The date of the cancelled invoice */
  date: string;
}

/** documents/<id>.json with `kind: 'invoice'`: an invoice, a draft until it is issued (ADR 0004) */
export interface InvoiceFile extends InvoiceContent {
  schemaVersion: number;
  id: DocumentId;
  kind: 'invoice';
  /** The customer; like a quote, the draft shows the contact's current data */
  customerId: ContactId;
  /** The account of the company the invoice is paid to; it may have been removed since */
  accountId: AccountId;
  /**
   * The contact the invoice names as the organiser of an event, on whose behalf it is issued (F33); null when none. Its
   * profile goes into the snapshot when the invoice is issued. It changes neither the totals nor the tax treatment.
   */
  organiserId: ContactId | null;
  /** The quote the invoice was made from; null when it was written without one */
  quoteId: DocumentId | null;
  /**
   * null for a draft. Once issued, the invoice never changes again: not in the app, not by the merge, and its PDF is
   * never overwritten (ADR 0004). Not a mergeable field: the issued state wins as a whole.
   */
  issued: IssuedInfo | null;
  /**
   * For a cancellation invoice (Stornorechnung): the issued invoice it cancels; null for any other invoice. A
   * cancellation is issued as soon as it is made (app/issue.ts), so it is never a draft. Not a mergeable field.
   */
  cancels: CancelledInvoice | null;
  createdAt: string;
  /** Soft delete: a deleted draft stays in its file and is hidden in the app */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<InvoiceMergeableField, string>>;
}

/** Payment fields merged one by one. A payment never changes, so only its deletion is a change, and a deletion wins like any other field. */
const PAYMENT_MERGEABLE: Record<PaymentMergeableField, true> = { deletedAt: true };
export const PAYMENT_MERGEABLE_FIELDS = keysOf(PAYMENT_MERGEABLE);
export type PaymentMergeableField = 'deletedAt';

/**
 * payments/<id>.json: money received for an issued invoice, booked to one of the bank accounts. Its content is never
 * changed; a wrong payment is soft-deleted and the deletion is written to the audit log. The payments of an invoice
 * are a separate file each, so that two devices recording payments for the same invoice never overwrite each other.
 */
export interface PaymentFile extends Omit<PaymentContent, 'accountId'> {
  schemaVersion: number;
  id: PaymentId;
  /** The issued invoice the payment belongs to */
  invoiceId: DocumentId;
  /** The account the money arrived on; it may have been removed since (then it stays as it was) */
  accountId: AccountId;
  createdAt: string;
  /** Soft delete: a deleted payment stays in its file and counts as no payment */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<PaymentMergeableField, string>>;
}

/**
 * dunnings/<id>.json: a dunning (Mahnung) of an issued invoice, as it was issued: its level, its date, the open amount it
 * was made on, and the interest, the flat fee and the fee it claims. A dunning is a letter that went out, so it never
 * changes and is never deleted; the claim of the invoice is its open amount plus what all its dunnings claim.
 */
export interface DunningFile {
  schemaVersion: number;
  id: DunningId;
  /** The issued invoice the dunning is about */
  invoiceId: DocumentId;
  level: DunningLevel;
  /** The date of the dunning (YYYY-MM-DD) */
  date: string;
  /** Decides the interest rate and the flat fee: a business customer or a consumer */
  debtor: Debtor;
  /** The amount open on the invoice on that date */
  open: Cents;
  /** The first day of the interest this dunning claims */
  interestFrom: string;
  interest: Cents;
  /** The flat fee (40 €) of a business customer, charged once for the claim; 0 otherwise */
  flatFee: Cents;
  /** The dunning fee typed in; 0 when none */
  fee: Cents;
  /** The day by which the debtor is asked to pay (YYYY-MM-DD) */
  payBy: string;
  createdAt: string;
}

/** Decisions of the customer on a finalized quote are merged one by one: only their deletion is a change */
const QUOTE_STATUS_MERGEABLE: Record<QuoteStatusMergeableField, true> = { deletedAt: true };
export const QUOTE_STATUS_MERGEABLE_FIELDS = keysOf(QUOTE_STATUS_MERGEABLE);
export type QuoteStatusMergeableField = 'deletedAt';

/**
 * quoteStatus/<id>.json: the decision of the customer on a finalized quote, accepted or declined, with its date (F21). A
 * decision never changes; a wrong one is removed (soft delete) and the removal is logged. The quote itself does not change.
 */
export interface QuoteStatusFile {
  schemaVersion: number;
  id: QuoteStatusId;
  /** The finalized quote the decision is about */
  quoteId: DocumentId;
  decision: QuoteDecision;
  /** The date the customer decided (YYYY-MM-DD) */
  date: string;
  createdAt: string;
  /** Soft delete: a removed decision stays in its file and counts as no decision */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<QuoteStatusMergeableField, string>>;
}

/** Expense fields merged one by one; like items, a deletion survives edits made elsewhere */
const EXPENSE_MERGEABLE: Record<keyof ExpenseProfile | 'receipt' | 'deletedAt', true> = {
  date: true,
  supplier: true,
  supplierId: true,
  reference: true,
  gross: true,
  taxTreatment: true,
  vatRate: true,
  serviceDate: true,
  invoiceDate: true,
  category: true,
  accountId: true,
  note: true,
  receipt: true,
  deletedAt: true,
};
export const EXPENSE_MERGEABLE_FIELDS = keysOf(EXPENSE_MERGEABLE);
export type ExpenseMergeableField = keyof ExpenseProfile | 'receipt' | 'deletedAt';

/**
 * expenses/<id>.json: what the business paid for (domain/expense.ts). Edited like an item; a removed expense stays in its
 * file and is hidden in the app. `accountId` is the account the money left and `supplierId` the contact of the supplier;
 * either may have been removed since.
 */
export interface ExpenseFile extends Omit<ExpenseProfile, 'accountId' | 'supplierId'> {
  schemaVersion: number;
  id: ExpenseId;
  accountId: AccountId | null;
  supplierId: ContactId | null;
  /** The receipt: a file in belege/<year>/ (type, size, SHA-256) or a link; null when there is none. Set by its own actions, merged field by field. */
  receipt: Receipt | null;
  createdAt: string;
  /** Soft delete: a deleted expense stays in its file and is hidden in the app */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<ExpenseMergeableField, string>>;
}

/** Payout fields merged one by one; like expenses, a deletion survives edits made elsewhere */
const PAYOUT_MERGEABLE: Record<keyof PayoutProfile | 'deletedAt', true> = {
  date: true,
  accountId: true,
  amount: true,
  payerId: true,
  period: true,
  taxTreatment: true,
  vatRate: true,
  statementUrl: true,
  note: true,
  deletedAt: true,
};
export const PAYOUT_MERGEABLE_FIELDS = keysOf(PAYOUT_MERGEABLE);
export type PayoutMergeableField = keyof PayoutProfile | 'deletedAt';

/**
 * payouts/<id>.json: income without an invoice of kontor, for example the payout of a platform (domain/payout.ts). Edited
 * like an expense; a removed payout stays in its file and is hidden in the app. `accountId` is the account the money arrived
 * on and may have been removed since; `payerId` is the contact that paid.
 */
export interface PayoutFile extends Omit<PayoutProfile, 'accountId' | 'payerId'> {
  schemaVersion: number;
  id: PayoutId;
  accountId: AccountId;
  payerId: ContactId;
  createdAt: string;
  /** Soft delete: a deleted payout stays in its file, is hidden in the app and counts as no income */
  deletedAt: string | null;
  fieldUpdatedAt: Partial<Record<PayoutMergeableField, string>>;
}

/** documents/<id>.json: quotes and invoices, told apart by `kind` */
export type DocumentFile = QuoteFile | InvoiceFile;

export const isQuote = (d: DocumentFile): d is QuoteFile => d.kind === 'quote';
export const isInvoice = (d: DocumentFile): d is InvoiceFile => d.kind === 'invoice';

/** What a new version of a finalized quote replaces: that quote, and the next version of the same first number */
export const nextVersionOf = (q: QuoteFile & { issued: IssuedInfo }): RevisedQuote => ({
  id: q.id,
  number: q.issued.number,
  date: q.date,
  firstNumber: q.revises?.firstNumber ?? q.issued.number,
  version: (q.revises?.version ?? 1) + 1,
});

/**
 * The IDs of the invoices that a cancellation exists for, built in one pass. Use it instead of calling `cancellationOf`
 * once per invoice, which scans every document each time (O(n²) over a list).
 */
export function cancelledIds(documents: Iterable<DocumentFile>): Set<DocumentId> {
  const ids = new Set<DocumentId>();
  for (const d of documents) if (d.kind === 'invoice' && d.cancels) ids.add(d.cancels.id);
  return ids;
}

/** The cancellation of an invoice, if it has one */
export function cancellationOf(documents: Iterable<DocumentFile>, id: DocumentId): InvoiceFile | undefined {
  for (const d of documents) if (d.kind === 'invoice' && d.cancels?.id === id) return d;
  return undefined;
}

/**
 * The number ranges: invoices (with their cancellations) and quotes. Each range has its own counters
 * (numbering/<range>.json) and its own folder of PDFs, so the numbers of one range never block the other.
 */
export type NumberRange = 'invoice' | 'quote';
export const NUMBER_RANGES: readonly NumberRange[] = ['invoice', 'quote'];

/** The folder in documents/ with the PDFs of each number range */
export const ISSUED_DIRS: Readonly<Record<NumberRange, string>> = { invoice: 'issued', quote: 'quotes' };

/** A number given to a document, written before its PDF so that a second writer is noticed (ADR 0004) */
export interface Reservation {
  number: string;
  counterKey: string;
  counter: number;
  documentId: DocumentId;
  /** The browser that reserved it */
  device: string;
  at: string;
}

/** numbering/<range>.json: the highest counter per key and the latest reservations */
export interface NumberingFile {
  schemaVersion: number;
  range: NumberRange;
  /** The highest counter per key ("2026", or "all" for a pattern without year) */
  counters: { key: string; last: number }[];
  /** The latest reservations, newest last; the audit log keeps all of them */
  reservations: Reservation[];
}

export interface AuditBase {
  at: string;
  documentId: DocumentId;
  number: string;
  /** The files written, with their SHA-256 */
  files: { file: string; sha256: string }[];
  device: string;
}

/**
 * What a line about issuing says of the record (ADR 0009): the hash it was written with (`issued.recordSha256`), and its
 * totals in cents, VAT summed over the rates
 */
export interface AuditIssued {
  recordSha256: string | null;
  totals: { net: Cents; vat: Cents; gross: Cents };
}

/**
 * A line of audit/<YYYY-MM>.jsonl: what happened to a document, appended and never changed. `issue`: an invoice was
 * issued; `cancel`: a cancellation invoice was issued, `cancels` names the invoice it cancels; `issueQuote`: a quote was
 * finalized. The repository adds `prev` to every line it writes, the hash of the line before it (ADR 0009).
 */
export type AuditEntry =
  | (AuditBase & AuditIssued & { action: 'issue' })
  | (AuditBase & AuditIssued & { action: 'cancel'; cancels: { documentId: DocumentId; number: string } })
  | (AuditBase & AuditIssued & { action: 'issueQuote' })
  | (AuditBase & { action: 'recordPayment'; payment: AuditPayment })
  | (AuditBase & { action: 'deletePayment'; payment: AuditPayment })
  | (AuditBase & { action: 'dunning'; dunning: AuditDunning })
  | (AuditBase & { action: 'send'; send: AuditSend })
  | (AuditBase & { action: 'quoteDecision'; quoteStatus: AuditQuoteDecision })
  | (AuditBase & { action: 'deleteQuoteDecision'; quoteStatus: AuditQuoteDecision })
  | AuditExpenseEntry
  | AuditPayoutEntry;

/** The audit lines about documents (issue, cancel, payments, dunnings, mails, quote decisions); not the ones about receipts or payouts */
export type DocumentAuditEntry = Exclude<AuditEntry, AuditExpenseEntry | AuditPayoutEntry>;

/** The receipt as an audit line names it: the file in belege/ with its SHA-256, or the link */
export type AuditReceipt = { kind: 'file'; year: string; name: string; sha256: string } | { kind: 'link'; url: string };

/**
 * A line of audit/<YYYY-MM>.jsonl about the receipt of an expense: `attachReceipt` for a file or a link that was attached,
 * `detachReceipt` for the one that was removed. The file of a removed receipt stays in the folder (it is kept).
 */
export interface AuditExpenseEntry {
  at: string;
  action: 'attachReceipt' | 'detachReceipt';
  expenseId: ExpenseId;
  receipt: AuditReceipt;
  device: string;
}

/** The payout a line of the audit log is about: what the books count, and the tax treatment the person chose */
export interface AuditPayout {
  id: PayoutId;
  date: string;
  amount: Cents;
  payerId: ContactId;
  taxTreatment: PayoutProfile['taxTreatment'];
}

/**
 * A line of audit/<YYYY-MM>.jsonl about a payout: `bookPayout` when it was booked, `changePayout` when it was edited (the
 * line holds the state after the change), `deletePayout` when it was removed (soft delete).
 */
export interface AuditPayoutEntry {
  at: string;
  action: 'bookPayout' | 'changePayout' | 'deletePayout';
  payout: AuditPayout;
  device: string;
}

/**
 * The mail a line of the audit log is about (`send`): what it is for, the channel it was prepared with and the recipient.
 * kontor prepares a mail and never sends one, so the line says the mail was prepared, not that it went out. `dunningId`
 * is the dunning for a letter, null otherwise; the file attached is in the line's `files`, a letter has none.
 */
export interface AuditSend {
  kind: SendKind;
  channel: SendChannel;
  to: string;
  dunningId: DunningId | null;
}

/** The decision on a quote a line of the audit log is about: the decision and its date */
export interface AuditQuoteDecision {
  id: QuoteStatusId;
  decision: QuoteDecision;
  date: string;
}

/** The dunning a line of the audit log is about; `amount` is what it adds to the claim */
export interface AuditDunning {
  id: DunningId;
  level: DunningLevel;
  date: string;
  amount: Cents;
}

/** The payment a line of the audit log is about; `documentId` and `number` of the line are its invoice */
export interface AuditPayment {
  id: PaymentId;
  date: string;
  amount: Cents;
}

/** What a backup holds */
export interface BackupSnapshot {
  company: CompanyFile;
  contacts: readonly ContactFile[];
  items: readonly ItemFile[];
  documents: readonly DocumentFile[];
  payments: readonly PaymentFile[];
  dunnings: readonly DunningFile[];
  quoteStatuses: readonly QuoteStatusFile[];
  expenses: readonly ExpenseFile[];
  payouts: readonly PayoutFile[];
}

/**
 * One line of backups/<YYYY-MM-DD>.jsonl.gz, the state of the company folder on that day (#93): the header first, then
 * one line per record, the kind named as `migrate` names it. Backups of earlier versions are one pretty-printed JSON
 * file, backups/<YYYY-MM-DD>.json, with the snapshot and `schemaVersion` and `createdAt` at the top level.
 */
export type BackupLine =
  | { kind: 'backup'; schemaVersion: number; createdAt: string }
  | { kind: 'company'; record: CompanyFile }
  | { kind: 'contact'; record: ContactFile }
  | { kind: 'item'; record: ItemFile }
  | { kind: 'document'; record: DocumentFile }
  | { kind: 'payment'; record: PaymentFile }
  | { kind: 'dunning'; record: DunningFile }
  | { kind: 'quoteStatus'; record: QuoteStatusFile }
  | { kind: 'expense'; record: ExpenseFile }
  | { kind: 'payout'; record: PayoutFile };
