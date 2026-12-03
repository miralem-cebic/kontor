import type { AccountDetails } from '../domain/bankAccount';
import type { CompanyProfile } from '../domain/company';
import type { ContactProfile } from '../domain/contact';
import type { ExpenseProfile } from '../domain/expense';
import type { PayoutProfile } from '../domain/payout';
import { cancellationContent, type InvoiceContent, type IssuedInfo } from '../domain/invoice';
import type { ItemProfile } from '../domain/item';
import type { PaymentContent } from '../domain/payment';
import type { QuoteDecision } from '../domain/quoteStatus';
import type { QuoteContent } from '../domain/quote';
import { stampNow } from './clock';
import { newAccountId, newCompanyId, newContactId, newDocumentId, newDunningId, newExpenseId, newItemId, newPaymentId, newPayoutId, newQuoteStatusId, type AccountId, type ContactId, type DocumentId, type ImportBatchId } from './ids';
import {
  CONTACT_MERGEABLE_FIELDS,
  EXPENSE_MERGEABLE_FIELDS,
  type ExpenseFile,
  type ExpenseMergeableField,
  INVOICE_MERGEABLE_FIELDS,
  ITEM_MERGEABLE_FIELDS,
  MERGEABLE_FIELDS,
  PAYMENT_MERGEABLE_FIELDS,
  PAYOUT_MERGEABLE_FIELDS,
  type PayoutFile,
  type PayoutMergeableField,
  QUOTE_STATUS_MERGEABLE_FIELDS,
  QUOTE_MERGEABLE_FIELDS,
  type BankAccount,
  type CompanyFile,
  type ContactFile,
  type ContactMergeableField,
  type InvoiceFile,
  type InvoiceMergeableField,
  type ItemFile,
  type ItemMergeableField,
  type DunningFile,
  type MergeableField,
  type PaymentFile,
  type QuoteStatusFile,
  type QuoteStatusMergeableField,
  type PaymentMergeableField,
  type QuoteFile,
  type QuoteMergeableField,
  type RevisedQuote,
} from './types';

/** Version of every file in the company folder. Increase it for every change of a file format (see migrations.ts). */
export const SCHEMA_VERSION = 19;

export const nowIso = (): string => stampNow();

/** A new company file with its first account as the default. Every field counts as changed at creation time. */
export function makeCompany(profile: CompanyProfile, account: AccountDetails): CompanyFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<MergeableField, string>> = {};
  for (const f of MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  const first = makeAccount(account);
  return { schemaVersion: SCHEMA_VERSION, id: newCompanyId(), ...profile, bank: { defaultAccountId: first.id, accounts: [first] }, createdAt: at, fieldUpdatedAt };
}

/** A new account of a company */
export const makeAccount = (details: AccountDetails): BankAccount => ({ id: newAccountId(), ...details, deletedAt: null });

/** A new contact file. Every field counts as changed at creation time. `importBatchId` is the import it comes from, if any. */
export function makeContact(profile: ContactProfile, importBatchId: ImportBatchId | null = null): ContactFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<ContactMergeableField, string>> = {};
  for (const f of CONTACT_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newContactId(), ...profile, importBatchId, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/** A new item of the catalogue. Every field counts as changed at creation time. `importBatchId` is the import it comes from, if any. */
export function makeItem(profile: ItemProfile, importBatchId: ImportBatchId | null = null): ItemFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<ItemMergeableField, string>> = {};
  for (const f of ITEM_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newItemId(), ...profile, importBatchId, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/** A new quote, a draft; `revises` makes it a new version of a finalized quote (nextVersionOf). Every field counts as changed at creation time. */
export function makeQuote(customerId: ContactId, content: QuoteContent, revises: RevisedQuote | null = null): QuoteFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<QuoteMergeableField, string>> = {};
  for (const f of QUOTE_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newDocumentId(), kind: 'quote', customerId, ...content, issued: null, revises, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/** A new invoice draft, made from a quote or not, with an organiser (F33) or none. Every field counts as changed at creation time. */
export function makeInvoice(customerId: ContactId, accountId: AccountId, content: InvoiceContent, quoteId: DocumentId | null, organiserId: ContactId | null = null): InvoiceFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<InvoiceMergeableField, string>> = {};
  for (const f of INVOICE_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newDocumentId(), kind: 'invoice', customerId, accountId, organiserId, quoteId, ...content, issued: null, cancels: null, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/**
 * The cancellation of an issued invoice, dated `today` (cancellationContent); `id` is its cancellationId. The issue
 * flow gives it its number at once (app/issue.ts).
 */
export function makeCancellation(original: InvoiceFile & { issued: IssuedInfo }, today: string, id: DocumentId): InvoiceFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<InvoiceMergeableField, string>> = {};
  for (const f of INVOICE_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    kind: 'invoice',
    customerId: original.customerId,
    accountId: original.accountId,
    organiserId: original.organiserId,
    quoteId: null,
    ...cancellationContent(original, today),
    issued: null,
    cancels: { id: original.id, number: original.issued.number, date: original.date },
    createdAt: at,
    deletedAt: null,
    fieldUpdatedAt,
  };
}

/**
 * A new payment of an issued invoice. Every field counts as changed at creation time. A payment is never changed
 * afterwards; only its deletion (a soft delete) is a change.
 */
export function makePayment(invoiceId: DocumentId, content: Omit<PaymentContent, 'accountId'> & { accountId: AccountId }): PaymentFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<PaymentMergeableField, string>> = {};
  for (const f of PAYMENT_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newPaymentId(), invoiceId, ...content, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/** A new dunning of an issued invoice, from what its plan claims (domain/dunning.ts). A dunning is never changed afterwards. */
export function makeDunning(invoiceId: DocumentId, content: Omit<DunningFile, 'schemaVersion' | 'id' | 'invoiceId' | 'createdAt'>): DunningFile {
  return { schemaVersion: SCHEMA_VERSION, id: newDunningId(), invoiceId, ...content, createdAt: nowIso() };
}

/**
 * A new decision of the customer on a finalized quote (F21). Every field counts as changed at creation time. A decision
 * never changes; removing it is a deletion of its own.
 */
export function makeQuoteStatus(quoteId: DocumentId, content: { decision: QuoteDecision; date: string }): QuoteStatusFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<QuoteStatusMergeableField, string>> = {};
  for (const f of QUOTE_STATUS_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newQuoteStatusId(), quoteId, ...content, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/**
 * A new expense. Every field counts as changed at creation time. `accountId` and `supplierId` are an active account and a
 * contact of the company, checked by the form (readExpense); the expense keeps them when they are removed later.
 */
export function makeExpense(profile: Omit<ExpenseProfile, 'accountId' | 'supplierId'> & { accountId: AccountId | null; supplierId: ContactId | null }): ExpenseFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<ExpenseMergeableField, string>> = {};
  for (const f of EXPENSE_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newExpenseId(), ...profile, receipt: null, createdAt: at, deletedAt: null, fieldUpdatedAt };
}

/**
 * A new payout. Every field counts as changed at creation time. `accountId` and `payerId` are an active account of the
 * company and a contact, checked by the form (readPayout); the payout keeps them when they are removed later.
 */
export function makePayout(profile: Omit<PayoutProfile, 'accountId' | 'payerId'> & { accountId: AccountId; payerId: ContactId }): PayoutFile {
  const at = nowIso();
  const fieldUpdatedAt: Partial<Record<PayoutMergeableField, string>> = {};
  for (const f of PAYOUT_MERGEABLE_FIELDS) fieldUpdatedAt[f] = at;
  return { schemaVersion: SCHEMA_VERSION, id: newPayoutId(), ...profile, createdAt: at, deletedAt: null, fieldUpdatedAt };
}
