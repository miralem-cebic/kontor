import type { AccountDetails } from '../domain/bankAccount';
import type { CompanyProfile } from '../domain/company';
import type { ContactProfile } from '../domain/contact';
import { effectiveTaxTreatment, invoiceTotals, issueProblems, smallBusinessRefusalOf, type IssuedFileRef, type IssuedInfo, type IssueSnapshot } from '../domain/invoice';
import { documentTotals } from '../domain/document';
import { isoDateOf } from '../domain/dates';
import { counterKey, nextCounter, numberFor } from '../domain/numbering';
import { quoteProblems } from '../domain/quote';
import { replacedAlready, versionNumber } from '../domain/quoteVersions';
import { cancellationId, type DocumentId } from '../data/ids';
import { recordSha256 } from '../data/integrity';
import type { Repository, StorageErrorKind } from '../data/repository';
import { makeCancellation, SCHEMA_VERSION } from '../data/schema';
import {
  cancellationOf,
  isQuote,
  type AuditBase,
  type AuditIssued,
  type DocumentAuditEntry,
  type BankAccount,
  type CompanyFile,
  type ContactFile,
  type DocumentFile,
  type InvoiceFile,
  type NumberingFile,
  type NumberRange,
  type PaymentFile,
  type QuoteFile,
  type Reservation,
} from '../data/types';
import { isValidId } from '../data/validate';
import { sha256Hex } from '../lib/sha256';
import { makeDocumentPdf, type LogoImage } from '../pdf/documentPdf';
import { putIssuedDocument, useApp } from '../store/appStore';
import { logoImage } from './documentPdf';
import { makeXRechnung } from './eInvoice';
import { companyTurnoverEntries } from './overview';
import { flushWrites, openRepository } from './session';

// Issuing an invoice (ADR 0004): the number is reserved in numbering/invoice.json and read back, the PDF is written
// once to documents/issued/<number>.pdf and its XRechnung beside it as <number>.xml (ADR 0005), the invoice gets its number, the snapshot of the master data, the PDF's
// SHA-256 (and that of the XML) and the hash of its own record (ADR 0009), and an entry with that hash and the totals is appended to
// audit/<YYYY-MM>.jsonl. A second attempt after a failure in the middle finds its
// own reservation and file and goes on with them, so a number is never given twice and never lost to this invoice.
// Cancelling an issued invoice issues its cancellation invoice the same way. Finalizing a quote ("Angebot
// abschließen") does the same in the quote range: numbering/quote.json and documents/quotes/<number>.pdf.

/**
 * `notReady`: the draft is incomplete (issueProblems, quoteProblems), or the invoice cannot be cancelled (not issued,
 * or a cancellation itself); `numberTaken`: the next number exists already, the range file fell behind;
 * `fileDiffers`: the PDF or XML of the reserved number, left by an earlier attempt, is not what the document gives now
 */
export type IssueFailure = 'notReady' | 'numberTaken' | 'fileDiffers' | StorageErrorKind;

type Failed = { ok: false; failure: IssueFailure };

/** The document as written: an issued invoice or cancellation, or a finalized quote */
export type IssueResult<D extends DocumentFile = InvoiceFile> = { ok: true; document: D; auditWritten: boolean } | Failed;

export interface IssueContext {
  repo: Repository;
  company: CompanyFile;
  contacts: ReadonlyMap<string, ContactFile>;
  documents: ReadonlyMap<string, DocumentFile>;
  /** The payments of the company: they decide the small business limit (§ 19 Abs. 1 and 2 UStG) */
  payments: ReadonlyMap<string, PaymentFile>;
  logo: LogoImage | null;
  /** The browser that issues, for the reservation and the audit log */
  device: string;
  now: Date;
}

/** Reservations the range file keeps; the audit log keeps every one */
const KEEP_RESERVATIONS = 50;

const fail = (failure: IssueFailure): Failed => ({ ok: false, failure });

const companyProfile = (c: CompanyFile): CompanyProfile => ({
  name: c.name,
  owner: c.owner,
  address: c.address,
  contact: c.contact,
  logo: c.logo,
  tax: c.tax,
  invoiceDefaults: c.invoiceDefaults,
});

const contactProfile = (c: ContactFile): ContactProfile => ({
  kind: c.kind,
  roles: c.roles,
  name: c.name,
  nameLine2: c.nameLine2,
  contactPerson: c.contactPerson,
  customerNumber: c.customerNumber,
  address: c.address,
  contact: c.contact,
  vatId: c.vatId,
  leitwegId: c.leitwegId,
  orderReference: c.orderReference,
  paymentTermDays: c.paymentTermDays,
  notes: c.notes,
  language: c.language,
});

function accountDetails(a: BankAccount): AccountDetails {
  switch (a.kind) {
    case 'bank':
      return { kind: 'bank', name: a.name, holder: a.holder, iban: a.iban, bic: a.bic };
    case 'paypal':
      return { kind: 'paypal', name: a.name, email: a.email };
  }
}

/** The issued documents of a range: invoices (with their cancellations) or quotes */
const issuedIn = (documents: ReadonlyMap<string, DocumentFile>, range: NumberRange): IssuedInfo[] =>
  [...documents.values()].flatMap((d) => (d.kind === range && d.issued ? [d.issued] : []));

/** The number pattern of a range, from the settings */
function patternOf(company: CompanyFile, range: NumberRange): string {
  switch (range) {
    case 'invoice':
      return company.invoiceDefaults.numberPattern;
    case 'quote':
      return company.invoiceDefaults.quotePattern;
  }
}

/** A number with the counter behind it and the counter's key */
interface Slot {
  number: string;
  counter: number;
  key: string;
}

/**
 * The number a document gets: the next counter of its key in the range of its kind; or, for a new version of a quote,
 * the first number with the version as a suffix and the counter of the first version, because a version is no new
 * quote. null when the quote a version replaces is not there as a finalized quote.
 */
function slotFor(doc: DocumentFile, ctx: IssueContext, numbering: NumberingFile, issued: readonly IssuedInfo[]): Slot | null {
  if (doc.kind === 'quote' && doc.revises) {
    const previous = ctx.documents.get(doc.revises.id);
    if (previous?.kind !== 'quote' || !previous.issued) return null;
    return { number: versionNumber(doc.revises.firstNumber, doc.revises.version), counter: previous.issued.counter, key: previous.issued.counterKey };
  }
  const pattern = patternOf(ctx.company, doc.kind);
  const key = counterKey(pattern, doc.date);
  const counter = nextCounter([
    ...numbering.counters.filter((c) => c.key === key).map((c) => c.last),
    ...numbering.reservations.filter((r) => r.counterKey === key).map((r) => r.counter),
    ...issued.filter((i) => i.counterKey === key).map((i) => i.counter),
  ]);
  return { number: numberFor(pattern, doc.date, counter), counter, key };
}

/**
 * The number of the document: its reservation from an earlier attempt, or its next number (slotFor), reserved and read
 * back. Every number known in the range (issued, reserved or as a file) is taken. A reservation from an earlier attempt
 * is used again only while it still fits the document: its counter key and its number are those the document's date
 * gives now. If the date moved (into another year, or another month in a pattern with {MM}), the old reservation stays
 * in the range file as a gap, as any abandoned reservation, and the document gets a new number.
 */
async function reserve(doc: DocumentFile, ctx: IssueContext): Promise<{ ok: true; reservation: Reservation; files: string[] } | Failed> {
  const range: NumberRange = doc.kind;
  const read = await ctx.repo.readNumbering(range);
  if (!read.ok) return fail(read.error.kind);
  const listed = await ctx.repo.listIssuedFiles(range);
  if (!listed.ok) return fail(listed.error.kind);
  const numbering: NumberingFile = read.value ?? { schemaVersion: SCHEMA_VERSION, range, counters: [], reservations: [] };

  const issued = issuedIn(ctx.documents, range);
  const slot = slotFor(doc, ctx, numbering, issued);
  if (!slot) return fail('notReady');
  const fits = (r: Reservation): boolean =>
    r.documentId === doc.id && r.counterKey === slot.key && r.number === (doc.kind === 'quote' && doc.revises ? slot.number : numberFor(patternOf(ctx.company, doc.kind), doc.date, r.counter));
  const own = numbering.reservations.find(fits);
  if (own) return { ok: true, reservation: own, files: listed.value };

  const { number, counter, key } = slot;
  const taken = new Set([...issued.map((i) => i.number), ...numbering.reservations.map((r) => r.number), ...listed.value.map((f) => f.replace(/\.(pdf|xml)$/, ''))]);
  if (taken.has(number)) return fail('numberTaken');

  const reservation: Reservation = { number, counterKey: key, counter, documentId: doc.id, device: ctx.device, at: ctx.now.toISOString() };
  const next: NumberingFile = {
    ...numbering,
    // a version keeps the counter of its first number: the highest counter stays
    counters: [...numbering.counters.filter((c) => c.key !== key), { key, last: Math.max(counter, ...numbering.counters.filter((c) => c.key === key).map((c) => c.last)) }],
    reservations: [...numbering.reservations, reservation].slice(-KEEP_RESERVATIONS),
  };
  const written = await ctx.repo.writeNumbering(next);
  if (!written.ok) return fail(written.error.kind);
  // the reservation holds when it is in the file as read back, and no other document holds the same number
  const holders = written.value.reservations.filter((r) => r.number === number);
  if (holders.length !== 1 || holders[0]?.documentId !== doc.id) return fail('conflict');
  return { ok: true, reservation, files: listed.value };
}

/** Issues a saved, complete draft. Calling it again for an issued invoice returns it unchanged. */
export async function issue(id: DocumentId, ctx: IssueContext): Promise<IssueResult> {
  const inv = ctx.documents.get(id);
  if (!inv || inv.kind !== 'invoice' || inv.deletedAt) return fail('notReady');
  if (inv.issued) return { ok: true, document: inv, auditWritten: true };
  const { company } = ctx;
  const customer = ctx.contacts.get(inv.customerId);
  const account = company.bank.accounts.find((a) => a.id === inv.accountId);
  const organiser = inv.organiserId ? ctx.contacts.get(inv.organiserId) : undefined;
  const smallBusiness = company.tax.vat.kind === 'smallBusiness';
  const problems = issueProblems({
    lineCount: inv.lines.length,
    gross: invoiceTotals(inv, smallBusiness).gross,
    taxTreatment: effectiveTaxTreatment(inv.taxTreatment, smallBusiness),
    customer: customer ?? null,
    ownVatId: company.tax.vatId,
    accountActive: !!account && !account.deletedAt,
    organiserActive: !inv.organiserId || (!!organiser && !organiser.deletedAt),
    smallBusinessRefusal: smallBusinessRefusalOf(inv, smallBusiness, smallBusiness ? companyTurnoverEntries(company, ctx.documents, ctx.payments) : []),
  });
  if (problems.length > 0 || !customer || !account) return fail('notReady');
  const snapshot = { company: companyProfile(company), customer: contactProfile(customer), account: accountDetails(account), organiser: organiser ? contactProfile(organiser) : null };
  return finalize(inv, snapshot, ctx);
}

/**
 * Cancels an issued invoice: its cancellation (cancellationContent) is issued at once with the next number of the
 * invoice range, with the master data the invoice was issued with, so that it reverses exactly what the invoice said.
 * The invoice itself does not change; it counts as cancelled because its cancellation exists. Calling it again
 * returns the cancellation issued before; an interrupted attempt is finished by the next one, as when issuing.
 */
export async function cancel(id: DocumentId, ctx: IssueContext): Promise<IssueResult> {
  const original = ctx.documents.get(id);
  if (!original || original.kind !== 'invoice' || !original.issued || original.cancels) return fail('notReady');
  const done = cancellationOf(ctx.documents.values(), original.id);
  if (done) return { ok: true, document: done, auditWritten: true };
  const cancellation = makeCancellation({ ...original, issued: original.issued }, isoDateOf(ctx.now), await cancellationId(original.id));
  return finalize(cancellation, original.issued.snapshot, ctx);
}

/**
 * Finalizes a saved quote ("Angebot abschließen"): it gets the next number of the quote range (a new version: the first
 * number with its version), a snapshot of the master data with the default account (the one its footer shows) and its
 * PDF in documents/quotes/, and stays as it is from then on. Calling it again for a finalized quote returns it unchanged.
 */
export async function issueQuote(id: DocumentId, ctx: IssueContext): Promise<IssueResult<QuoteFile>> {
  const quote = ctx.documents.get(id);
  if (!quote || quote.kind !== 'quote' || quote.deletedAt) return fail('notReady');
  if (quote.issued) return { ok: true, document: quote, auditWritten: true };
  const { company } = ctx;
  const customer = ctx.contacts.get(quote.customerId);
  const account = company.bank.accounts.find((a) => a.id === company.bank.defaultAccountId);
  const newerVersion = replacedAlready([...ctx.documents.values()].filter(isQuote), quote);
  const problems = quoteProblems({ hasCustomer: !!customer, lineCount: quote.lines.length, validUntil: quote.validUntil, newerVersion }, isoDateOf(ctx.now));
  if (problems.length > 0 || !customer || !account) return fail('notReady');
  return finalize(quote, { company: companyProfile(company), customer: contactProfile(customer), account: accountDetails(account), organiser: null }, ctx);
}

/** What the audit log says about the document: issued, a cancellation, or a finalized quote */
function auditEntry(doc: DocumentFile, base: AuditBase & AuditIssued): DocumentAuditEntry {
  switch (doc.kind) {
    case 'quote':
      return { ...base, action: 'issueQuote' };
    case 'invoice':
      return doc.cancels ? { ...base, action: 'cancel', cancels: { documentId: doc.cancels.id, number: doc.cancels.number } } : { ...base, action: 'issue' };
  }
}

/** Net, VAT and gross of the issued document, as its PDF shows them, for its line in the audit log */
function auditTotals(doc: DocumentFile, issued: IssuedInfo): AuditIssued['totals'] {
  const smallBusiness = issued.snapshot.company.tax.vat.kind === 'smallBusiness';
  const totals = doc.kind === 'invoice' ? invoiceTotals(doc, smallBusiness) : documentTotals(doc.lines, smallBusiness, doc.discount);
  return { net: totals.net, vat: totals.tax, gross: totals.gross };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Writes a file of an issued document, or takes the one an earlier attempt wrote, if it has the same bytes. `files` are
 * those of the range before this attempt.
 */
async function writeOnce(repo: Repository, range: NumberRange, files: readonly string[], file: string, bytes: Uint8Array): Promise<{ ok: true; ref: IssuedFileRef } | Failed> {
  if (files.includes(file)) {
    const existing = await repo.readIssuedFile(range, file);
    if (!existing.ok) return fail(existing.error.kind);
    if (!sameBytes(existing.value, bytes)) return fail('fileDiffers');
  } else {
    const written = await repo.writeIssuedFile(range, file, bytes);
    if (!written.ok) return fail(written.error.kind);
  }
  return { ok: true, ref: { file, sha256: await sha256Hex(bytes.slice()) } };
}

/** Reserves the number, writes the PDF and the XRechnung, saves the document as issued and appends the audit entry */
async function finalize<D extends DocumentFile>(doc: D, snapshot: IssueSnapshot, ctx: IssueContext): Promise<IssueResult<D>> {
  const range: NumberRange = doc.kind;
  const reserved = await reserve(doc, ctx);
  if (!reserved.ok) return reserved;
  const { number, counter, counterKey: key } = reserved.reservation;

  // The PDF is written once and never overwritten. It is made with the time of the reservation as its creation date, so
  // the same document always gives the same bytes. A file of this number from an earlier attempt is recorded only if
  // it is byte for byte what the document gives now; if the draft was edited since (or the file is not ours), the
  // record and the PDF would disagree, so nothing is issued and the file stays as it is.
  // the PDF is in the language of the customer, and stays so
  const file = `${number}.pdf`;
  const pdf = await makeDocumentPdf(
    { company: snapshot.company, document: doc, customer: snapshot.customer, account: snapshot.account, organiser: snapshot.organiser, lang: snapshot.customer.language, number },
    ctx.logo,
    new Date(reserved.reservation.at),
  );
  const pdfRef = await writeOnce(ctx.repo, range, reserved.files, file, pdf.bytes);
  if (!pdfRef.ok) return pdfRef;

  // The XRechnung of the invoice, when it can be one (ADR 0005); it is made of the same record and snapshot, and what
  // is said above about the PDF holds for it too.
  const xmlFile = `${number}.xml`;
  const xml = doc.kind === 'invoice' ? makeXRechnung(doc, { number, snapshot }) : null;
  let xmlRef: IssuedFileRef | null = null;
  if (xml?.ok) {
    const written = await writeOnce(ctx.repo, range, reserved.files, xmlFile, xml.value);
    if (!written.ok) return written;
    xmlRef = written.ref;
  } else if (reserved.files.includes(xmlFile)) return fail('fileDiffers');

  // the record gets the hash of itself as it is written; every load checks the file against it (ADR 0009)
  const unhashed: IssuedInfo = { number, counter, counterKey: key, issuedAt: ctx.now.toISOString(), snapshot, pdf: pdfRef.ref, xml: xmlRef, recordSha256: null };
  const issued: IssuedInfo = { ...unhashed, recordSha256: recordSha256({ ...doc, issued: unhashed }) };
  const saved = await ctx.repo.saveDocument({ ...doc, issued });
  if (!saved.ok) return fail(saved.error.kind);
  if (saved.value.kind !== doc.kind || saved.value.issued?.number !== number) return fail('conflict');

  // what the folder holds: this record, or the one an earlier attempt wrote with this number
  const written = saved.value.issued;
  const at = ctx.now.toISOString();
  const audit = await ctx.repo.appendAudit(
    at.slice(0, 7),
    auditEntry(doc, { at, documentId: doc.id, number, files: xmlRef ? [pdfRef.ref, xmlRef] : [pdfRef.ref], device: ctx.device, recordSha256: written.recordSha256, totals: auditTotals(saved.value, written) }),
  );
  // the kind was checked above: the saved document is the issued `doc`
  return { ok: true, document: saved.value as D, auditWritten: audit.ok };
}

const DEVICE_KEY = 'kontor.device.v1';
let sessionDevice: string | null = null;

/** A random ID of this browser, kept in localStorage; per session when the storage is not available */
export function deviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (isValidId(stored)) return stored;
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return (sessionDevice ??= crypto.randomUUID());
  }
}

/** Runs `step` on the open company: what is pending is written first; the issued document goes into the store */
async function inOpenCompany<D extends DocumentFile>(step: (ctx: IssueContext) => Promise<IssueResult<D>>): Promise<IssueResult<D>> {
  const repo = openRepository();
  if (!repo) return fail('notFound');
  if (!(await flushWrites())) return fail('other');
  const { company, contacts, documents, payments } = useApp.getState();
  if (!company) return fail('notFound');
  let result: IssueResult<D>;
  try {
    result = await step({ repo, company, contacts, documents, payments, logo: await logoImage(), device: deviceId(), now: new Date() });
  } catch (e) {
    // for example the PDF could not be made; a reservation already written is used again by the next attempt
    console.error('Could not issue the document', e);
    return fail('other');
  }
  if (result.ok) putIssuedDocument(result.document);
  return result;
}

/** Issues an invoice draft of the open company */
export const issueInvoice = (id: DocumentId): Promise<IssueResult> => inOpenCompany((ctx) => issue(id, ctx));

/** Cancels an issued invoice of the open company; the result is its cancellation */
export const cancelInvoice = (id: DocumentId): Promise<IssueResult> => inOpenCompany((ctx) => cancel(id, ctx));

/** Finalizes a quote of the open company ("Angebot abschließen") */
export const finalizeQuote = (id: DocumentId): Promise<IssueResult<QuoteFile>> => inOpenCompany((ctx) => issueQuote(id, ctx));
