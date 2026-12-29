// Runtime checks for everything that is read from the company folder, a backup or the browser storage.
// The folder may be shared and written by other devices, so a value is only used after it has passed these checks.
// Hand-written on purpose: the app has no runtime dependencies beyond the UI stack.
//
// The checks are structural (types, known values, lengths) plus what other code relies on for safety:
// names that become file names (logo, number patterns) and IDs that become keys. A semantically wrong
// value that is still safe (an IBAN with a wrong check digit) is accepted here and reported by the forms.

import {
  LIMITS,
  LOGO_EXTENSION,
  LOGO_FILE,
  MAX_TRADE_TAX_MULTIPLIER_PERCENT,
  type BusinessType,
  type FooterParts,
  type InvoiceDefaults,
  type LogoRef,
  type LogoType,
  type TaxSettings,
  type VatMethod,
  type VatPeriod,
  type VatScheme,
} from '../domain/company';
import { ACCOUNT_LIMITS, MAX_ACCOUNTS, type AccountDetails } from '../domain/bankAccount';
import { TEXT_LIMITS, type Address, type ContactDetails } from '../domain/check';
import { CONTACT_LIMITS, DOCUMENT_LANGUAGES, type ContactKind, type ContactRoles, type DocumentLanguage } from '../domain/contact';
import { isIsoDate, isTimeOfDay } from '../domain/dates';
import { DOCUMENT_LIMITS, documentTotals, lineNetInRange, type DocumentLine } from '../domain/document';
import { NO_DISCOUNT, type Discount } from '../domain/discount';
import { INVOICE_LIMITS, TAX_TREATMENTS, type IssuedFileRef, type IssuedInfo, type IssueSnapshot, type ServicePeriod, type ServiceTime, type TaxTreatment } from '../domain/invoice';
import { EXPENSE_LIMITS, EXPENSE_TAX_TREATMENTS } from '../domain/expense';
import { isHttpsUrl } from '../domain/links';
import { PAYOUT_LIMITS, PAYOUT_TAX_TREATMENTS } from '../domain/payout';
import { isReceiptFileName, isReceiptLink, isReceiptYear, receiptTypeOf, RECEIPT_LINK_MAX_LENGTH, RECEIPT_MAX_BYTES, RECEIPT_NAME_MAX_LENGTH, type Receipt } from '../domain/receipt';
import { ITEM_LIMITS } from '../domain/item';
import { BASIS_POINTS_PER_UNIT, basisPoints, cents, lineNet, quantity, type BasisPoints, type Cents, type Quantity } from '../domain/money';
import { DUNNING_LEVELS, type Debtor, type DunningLevel } from '../domain/dunning';
import { MAX_PAYMENT_AMOUNT, PAYMENT_NOTE_LIMIT } from '../domain/payment';
import { QUOTE_DECISIONS, type QuoteDecision } from '../domain/quoteStatus';
import { QUOTE_LIMITS } from '../domain/quote';
import { versionNumber } from '../domain/quoteVersions';
import { counterOnlyProblem, MAX_PATTERN_LENGTH, patternProblem } from '../domain/numbering';
import { LOWEST_MIN_MULTIPLIER_PERCENT } from '../domain/tax/tradeTax';
import { UNITS, type UnitCode } from '../domain/units';
import { isVatRate } from '../domain/vat';
import { isPlausibleStamp, observeStamp } from './clock';
import { brandId, type Brand } from './ids';
import {
  CONTACT_MERGEABLE_FIELDS,
  INVOICE_MERGEABLE_FIELDS,
  ITEM_MERGEABLE_FIELDS,
  MERGEABLE_FIELDS,
  QUOTE_MERGEABLE_FIELDS,
  type BankAccount,
  type Banking,
  type CancelledInvoice,
  type CompanyFile,
  type ContactFile,
  type DocumentFile,
  type DunningFile,
  EXPENSE_MERGEABLE_FIELDS,
  type ExpenseFile,
  type InvoiceFile,
  type ItemFile,
  NUMBER_RANGES,
  type NumberingFile,
  PAYMENT_MERGEABLE_FIELDS,
  PAYOUT_MERGEABLE_FIELDS,
  type PayoutFile,
  QUOTE_STATUS_MERGEABLE_FIELDS,
  type PaymentFile,
  type QuoteStatusFile,
  type QuoteFile,
  type Reservation,
  type RevisedQuote,
} from './types';

export class InvalidRecordError extends Error {
  override name = 'InvalidRecordError';
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(`${path}: ${reason}`);
  }
}

export type Check<T> = (value: unknown, path: string) => T;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** Longer than any value the forms accept, so that a value from another device is not rejected for a few characters */
const MAX_TEXT = 4000;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * IDs come from file content and may become keys of records. Names that exist on every object
 * (`__proto__`, `constructor`, `toString`, …) are refused, so they can never shadow or pollute a record.
 */
export function isValidId(v: unknown): v is string {
  return typeof v === 'string' && ID_PATTERN.test(v) && !(v in Object.prototype);
}

const fail = (path: string, reason: string): never => {
  throw new InvalidRecordError(path, reason);
};

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'string') return `"${v.slice(0, 40)}"`;
  return typeof v === 'object' ? 'an object' : String(v);
}

/** Branded IDs: the brand is added here, after the check, and nowhere else from file content */
const idOf =
  <B extends string>(): Check<Brand<string, B>> =>
  (v, path) =>
    isValidId(v) ? brandId<B>(v) : fail(path, `expected an ID, got ${describe(v)}`);
const companyId = idOf<'CompanyId'>();
const contactId = idOf<'ContactId'>();
const accountId = idOf<'AccountId'>();
const itemId = idOf<'ItemId'>();
const documentId = idOf<'DocumentId'>();
const paymentId = idOf<'PaymentId'>();
const quoteStatusId = idOf<'QuoteStatusId'>();
const dunningId = idOf<'DunningId'>();
const expenseId = idOf<'ExpenseId'>();
const payoutId = idOf<'PayoutId'>();
const importBatchId = idOf<'ImportBatchId'>();

const text =
  (max: number = MAX_TEXT): Check<string> =>
  (v, path) => {
    if (typeof v !== 'string') return fail(path, `expected a string, got ${describe(v)}`);
    return v.length <= max ? v : fail(path, `longer than ${max} characters`);
  };
const num: Check<number> = (v, path) => (typeof v === 'number' && Number.isFinite(v) ? v : fail(path, `expected a number, got ${describe(v)}`));
const int =
  (min: number, max: number): Check<number> =>
  (v, path) =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fail(path, `expected a whole number from ${min} to ${max}, got ${describe(v)}`);
const bool: Check<boolean> = (v, path) => (typeof v === 'boolean' ? v : fail(path, `expected a boolean, got ${describe(v)}`));
// Timestamps are compared as strings by the merge, so only the canonical form the app writes is accepted
// (`YYYY-MM-DDTHH:mm:ss.sssZ`), and none further than a year ahead of the clock (clock.ts).
const dateTime: Check<string> = (v, path) => {
  if (typeof v === 'string' && isPlausibleStamp(v)) {
    observeStamp(v);
    return v;
  }
  return fail(path, `expected a timestamp like 2026-10-31T10:00:00.000Z (not more than a year ahead), got ${describe(v)}`);
};

function oneOf<T extends string>(values: readonly T[]): Check<T> {
  return (v, path) => (typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : fail(path, `unknown value ${describe(v)}`));
}

const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (v, path) =>
    v === null ? null : check(v, path);

/** A list of at most `max` entries, each of them checked */
const listOf =
  <T>(check: Check<T>, max: number): Check<T[]> =>
  (v, path) => {
    if (!Array.isArray(v)) return fail(path, `expected a list, got ${describe(v)}`);
    if (v.length > max) return fail(path, `more than ${max} entries`);
    return v.map((item: unknown, i) => check(item, `${path}[${i}]`));
  };

/**
 * An object with the given fields. Fields the app does not know are kept, so that they are written back unchanged;
 * a file from a newer format version is refused before it gets here (migrations.ts).
 */
function objectOf<T>(shape: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v, path) => {
    if (!isRecord(v)) return fail(path, `expected an object, got ${describe(v)}`);
    const out: Record<string, unknown> = { ...v };
    for (const key of Object.keys(shape) as (keyof T & string)[]) {
      out[key] = shape[key](v[key], `${path}.${key}`);
    }
    return out as T;
  };
}

/** A union with a `kind` field: the matching shape is checked */
function variant<T extends { kind: string }>(shapes: { [K in T['kind']]: Check<Extract<T, { kind: K }>> }): Check<T> {
  return (v, path) => {
    if (!isRecord(v)) return fail(path, `expected an object, got ${describe(v)}`);
    const kind = v['kind'];
    if (typeof kind !== 'string' || !Object.hasOwn(shapes, kind)) return fail(`${path}.kind`, `unknown value ${describe(kind)}`);
    return shapes[kind as T['kind']](v, path);
  };
}

const exactly =
  <V extends string>(value: V): Check<V> =>
  (v, path) =>
    v === value ? value : fail(path, `expected "${value}", got ${describe(v)}`);

const address = objectOf<Address>({
  street: text(LIMITS.street),
  postalCode: text(20),
  city: text(LIMITS.city),
  country: (v, path) => (typeof v === 'string' && /^[A-Z]{2}$/.test(v) ? v : fail(path, `expected a country code, got ${describe(v)}`)),
});

const contactDetails = objectOf<ContactDetails>({ email: text(LIMITS.email), phone: text(LIMITS.phone) });

const logoType = oneOf<LogoType>(['image/png', 'image/jpeg', 'image/svg+xml']);

/** The logo file name becomes a path in the folder: it must match the hash and the type exactly. */
const logo: Check<LogoRef> = (v, path) => {
  const ref = objectOf<LogoRef>({
    file: (f, p) => (typeof f === 'string' && LOGO_FILE.test(f) ? f : fail(p, `expected a logo file name, got ${describe(f)}`)),
    type: logoType,
    sha256: (h, p) => (typeof h === 'string' && SHA256.test(h) ? h : fail(p, `expected a SHA-256 hex digest, got ${describe(h)}`)),
  })(v, path);
  const [, prefix, ext] = LOGO_FILE.exec(ref.file) ?? [];
  if (prefix !== ref.sha256.slice(0, 16) || ext !== LOGO_EXTENSION[ref.type]) fail(`${path}.file`, 'does not match the hash or type');
  return ref;
};

const vatScheme = variant<VatScheme>({
  smallBusiness: objectOf({ kind: exactly('smallBusiness') }),
  regular: objectOf({
    kind: exactly('regular'),
    method: oneOf<VatMethod>(['cash', 'accrual']),
    period: oneOf<VatPeriod>(['monthly', 'quarterly', 'yearly']),
    permanentExtension: bool,
  }),
});

const business = variant<BusinessType>({
  freelance: objectOf({ kind: exactly('freelance') }),
  trade: objectOf({
    kind: exactly('trade'),
    municipality: text(LIMITS.municipality),
    // the lowest minimum of all years: a multiplier entered when it was allowed is still read in a later year
    multiplierPercent: int(LOWEST_MIN_MULTIPLIER_PERCENT, MAX_TRADE_TAX_MULTIPLIER_PERCENT),
  }),
});

const tax = objectOf<TaxSettings>({ taxNumber: text(40), vatId: text(20), vat: vatScheme, business });

const bankDetailsShape = {
  kind: exactly('bank'),
  name: text(ACCOUNT_LIMITS.name),
  holder: text(ACCOUNT_LIMITS.holder),
  iban: (v: unknown, path: string) => (typeof v === 'string' && /^[A-Z0-9]{0,34}$/.test(v) ? v : fail(path, `expected an IBAN, got ${describe(v)}`)),
  bic: (v: unknown, path: string) => (typeof v === 'string' && /^[A-Z0-9]{0,11}$/.test(v) ? v : fail(path, `expected a BIC, got ${describe(v)}`)),
};
const paypalDetailsShape = { kind: exactly('paypal'), name: text(ACCOUNT_LIMITS.name), email: text(LIMITS.email) };

/** The details of an account without its ID, as in the snapshot of an issued invoice */
const accountDetails = variant<AccountDetails>({ bank: objectOf(bankDetailsShape), paypal: objectOf(paypalDetailsShape) });

const bankAccount = variant<BankAccount>({
  bank: objectOf({ id: accountId, ...bankDetailsShape, deletedAt: nullable(dateTime) }),
  paypal: objectOf({ id: accountId, ...paypalDetailsShape, deletedAt: nullable(dateTime) }),
});

/** Account IDs are unique, so that a reference finds one account; the default is one of the active accounts */
const bank: Check<Banking> = (v, path) => {
  const b = objectOf<Banking>({ defaultAccountId: accountId, accounts: listOf(bankAccount, MAX_ACCOUNTS) })(v, path);
  const ids = new Set<string>();
  b.accounts.forEach((a, i) => {
    if (ids.has(a.id)) fail(`${path}.accounts[${i}].id`, 'used by another account');
    ids.add(a.id);
  });
  if (!b.accounts.some((a) => a.id === b.defaultAccountId && a.deletedAt === null)) fail(`${path}.defaultAccountId`, 'expected an active account of the list');
  return b;
};

/** The pattern produces file names (documents/issued/<number>.pdf): only valid patterns pass */
const numberPattern: Check<string> = (v, path) =>
  typeof v === 'string' && v.length <= MAX_PATTERN_LENGTH && patternProblem(v) === null ? v : fail(path, `expected a number pattern, got ${describe(v)}`);

/** A pattern of contact or item numbers: a counter, no date (F28) */
const counterPattern: Check<string> = (v, path) =>
  typeof v === 'string' && v.length <= MAX_PATTERN_LENGTH && counterOnlyProblem(v) === null ? v : fail(path, `expected a counter pattern, got ${describe(v)}`);

const footerParts = objectOf<FooterParts>({ address: bool, phone: bool, email: bool });

const invoiceDefaults = objectOf<InvoiceDefaults>({
  numberPattern,
  quotePattern: numberPattern,
  contactPattern: counterPattern,
  itemPattern: counterPattern,
  paymentTermDays: int(0, LIMITS.maxPaymentTermDays),
  footer: text(LIMITS.footer),
  footerParts,
});

/** Only the known fields are kept: the keys come from the file and must not become arbitrary keys of the record. */
const fieldTimestamps =
  <F extends string>(fields: readonly F[]): Check<Partial<Record<F, string>>> =>
  (v, path) => {
    if (!isRecord(v)) return fail(path, `expected an object, got ${describe(v)}`);
    const out: Partial<Record<F, string>> = {};
    for (const field of fields) {
      const value = v[field];
      if (value !== undefined) out[field] = dateTime(value, `${path}.${field}`);
    }
    return out;
  };

const companyProfileShape = {
  name: text(LIMITS.name),
  owner: text(LIMITS.owner),
  address,
  contact: contactDetails,
  logo: nullable(logo),
  tax,
  invoiceDefaults,
};

export const validateCompany: Check<CompanyFile> = objectOf<CompanyFile>({
  schemaVersion: num,
  id: companyId,
  ...companyProfileShape,
  bank,
  createdAt: dateTime,
  fieldUpdatedAt: fieldTimestamps(MERGEABLE_FIELDS),
});

const roles = objectOf<ContactRoles>({ customer: bool, supplier: bool });

const contactProfileShape = {
  kind: oneOf<ContactKind>(['company', 'person']),
  roles,
  name: text(CONTACT_LIMITS.name),
  nameLine2: text(CONTACT_LIMITS.nameLine2),
  contactPerson: text(CONTACT_LIMITS.contactPerson),
  customerNumber: text(CONTACT_LIMITS.customerNumber),
  address: nullable(address),
  contact: contactDetails,
  vatId: text(CONTACT_LIMITS.vatId),
  leitwegId: text(46),
  orderReference: text(CONTACT_LIMITS.orderReference),
  paymentTermDays: nullable(int(0, TEXT_LIMITS.maxPaymentTermDays)),
  notes: text(CONTACT_LIMITS.notes),
  language: oneOf<DocumentLanguage>(DOCUMENT_LANGUAGES),
};

export const validateContact: Check<ContactFile> = objectOf<ContactFile>({
  schemaVersion: num,
  id: contactId,
  importBatchId: nullable(importBatchId),
  ...contactProfileShape,
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(CONTACT_MERGEABLE_FIELDS),
});

const vatRate: Check<BasisPoints> = (v, path) => (isVatRate(v) ? v : fail(path, `expected a VAT rate, got ${describe(v)}`));
const netPrice: Check<Cents> = (v, path) => cents(int(0, ITEM_LIMITS.maxNetPrice)(v, path));

export const validateItem: Check<ItemFile> = objectOf<ItemFile>({
  schemaVersion: num,
  id: itemId,
  importBatchId: nullable(importBatchId),
  number: text(ITEM_LIMITS.number),
  name: text(ITEM_LIMITS.name),
  description: text(ITEM_LIMITS.description),
  unit: oneOf<UnitCode>(UNITS),
  netPrice,
  vatRate,
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(ITEM_MERGEABLE_FIELDS),
});

const isoDate: Check<string> = (v, path) => (typeof v === 'string' && isIsoDate(v) ? v : fail(path, `expected a date (YYYY-MM-DD), got ${describe(v)}`));
const lineQuantity: Check<Quantity> = (v, path) => {
  const q = int(-DOCUMENT_LIMITS.maxQuantity, DOCUMENT_LIMITS.maxQuantity)(v, path);
  return q !== 0 ? quantity(q) : fail(path, 'expected a quantity other than 0');
};

/** A discount (F23): none, a percentage of at most 100 %, or an amount of more than 0 */
const discountCheck: Check<Discount> = variant<Discount>({
  none: objectOf({ kind: exactly('none') }),
  percent: objectOf({ kind: exactly('percent'), rate: (v, path) => basisPoints(int(1, BASIS_POINTS_PER_UNIT)(v, path)) }),
  amount: objectOf({ kind: exactly('amount'), amount: (v, path) => cents(int(1, ITEM_LIMITS.maxNetPrice)(v, path)) }),
});

/** The line amount must stay in range: every total of the document is then an exact integer. A discount takes off no more than the line. */
const documentLine: Check<DocumentLine> = (v, path) => {
  const line = objectOf<DocumentLine>({
    group: text(DOCUMENT_LIMITS.groupTitle),
    name: text(ITEM_LIMITS.name),
    description: text(ITEM_LIMITS.description),
    quantity: lineQuantity,
    unit: oneOf<UnitCode>(UNITS),
    unitPrice: netPrice,
    vatRate,
    discount: discountCheck,
  })(v, path);
  if (!lineNetInRange(line.unitPrice, line.quantity)) return fail(path, 'the line amount is too large');
  const fits = line.discount.kind !== 'amount' || line.discount.amount <= Math.abs(lineNet(line.unitPrice, line.quantity));
  return fits ? line : fail(`${path}.discount`, 'the discount is larger than the line');
};

/** The discount of a whole document takes off no more than its lines add up to (F23) */
const documentDiscountFits = <T extends { lines: DocumentLine[]; discount: Discount }>(doc: T, path: string): T => {
  const fits = doc.discount.kind !== 'amount' || doc.discount.amount <= Math.abs(documentTotals(doc.lines, false, NO_DISCOUNT).net);
  return fits ? doc : fail(`${path}.discount`, 'the discount is larger than the lines');
};

/** The order of the dates is checked by the form; any two valid dates are safe */
const service = variant<ServicePeriod>({
  date: objectOf({ kind: exactly('date'), date: isoDate }),
  period: objectOf({ kind: exactly('period'), start: isoDate, end: isoDate }),
});

/** The time of an event's service (F32): a start, and an end or nothing */
const timeOfDay: Check<string> = (v, path) => (typeof v === 'string' && isTimeOfDay(v) ? v : fail(path, `expected a time (HH:MM), got ${describe(v)}`));
const serviceTime = objectOf<ServiceTime>({ start: timeOfDay, end: (v, path) => (v === '' ? '' : timeOfDay(v, path)) });

/** A document number becomes a file name (documents/issued/<number>.pdf, documents/quotes/<number>.pdf): only the characters a pattern can produce */
const documentNumber: Check<string> = (v, path) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v) ? v : fail(path, `expected a document number, got ${describe(v)}`));
const counterKey: Check<string> = (v, path) => (typeof v === 'string' && /^(\d{4}|all)$/.test(v) ? v : fail(path, `expected a year or "all", got ${describe(v)}`));
const counter = int(1, 999_999_999);
const sha256: Check<string> = (v, path) => (typeof v === 'string' && SHA256.test(v) ? v : fail(path, `expected a SHA-256 hex digest, got ${describe(v)}`));

const snapshot = objectOf<IssueSnapshot>({
  company: objectOf(companyProfileShape),
  customer: objectOf(contactProfileShape),
  account: accountDetails,
  organiser: nullable(objectOf(contactProfileShape)),
});

const issuedFileRef = objectOf<IssuedFileRef>({ file: text(100), sha256 });

/** The files of an issued invoice or a finalized quote are named after its number, so a file name from another device cannot point elsewhere */
const issued: Check<IssuedInfo> = (v, path) => {
  const info = objectOf<IssuedInfo>({
    number: documentNumber,
    counter,
    counterKey,
    issuedAt: dateTime,
    snapshot,
    pdf: issuedFileRef,
    xml: nullable(issuedFileRef),
    recordSha256: nullable(sha256),
  })(v, path);
  if (info.pdf.file !== `${info.number}.pdf`) return fail(`${path}.pdf.file`, 'does not match the number');
  return info.xml && info.xml.file !== `${info.number}.xml` ? fail(`${path}.xml.file`, 'does not match the number') : info;
};

const revisedQuote = objectOf<RevisedQuote>({ id: documentId, number: documentNumber, date: isoDate, firstNumber: documentNumber, version: int(2, 999) });

const quoteFields = objectOf<QuoteFile>({
  schemaVersion: num,
  id: documentId,
  kind: exactly('quote'),
  customerId: contactId,
  date: isoDate,
  validUntil: isoDate,
  subject: text(QUOTE_LIMITS.subject),
  introText: text(QUOTE_LIMITS.text),
  closingText: text(QUOTE_LIMITS.text),
  lines: listOf(documentLine, DOCUMENT_LIMITS.lines),
  groupTotalsOnly: bool,
  discount: discountCheck,
  issued: nullable(issued),
  revises: nullable(revisedQuote),
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(QUOTE_MERGEABLE_FIELDS),
});

/** A finalized version has the first number of the quote with its version as a suffix */
const quoteFile: Check<QuoteFile> = (v, path) => {
  const q = documentDiscountFits(quoteFields(v, path), path);
  if (q.issued?.xml) return fail(`${path}.issued.xml`, 'a quote has no e-invoice');
  return q.revises && q.issued && q.issued.number !== versionNumber(q.revises.firstNumber, q.revises.version) ? fail(`${path}.issued.number`, 'does not match the version') : q;
};

const cancelledInvoice = objectOf<CancelledInvoice>({ id: documentId, number: documentNumber, date: isoDate });

const invoiceFields = objectOf<InvoiceFile>({
  schemaVersion: num,
  id: documentId,
  kind: exactly('invoice'),
  customerId: contactId,
  accountId,
  organiserId: nullable(contactId),
  quoteId: nullable(documentId),
  date: isoDate,
  service,
  serviceTime: nullable(serviceTime),
  serviceLocation: text(INVOICE_LIMITS.serviceLocation),
  ticketNumber: text(INVOICE_LIMITS.ticketNumber),
  participant: text(INVOICE_LIMITS.participant),
  paymentTermDays: int(0, TEXT_LIMITS.maxPaymentTermDays),
  taxTreatment: oneOf<TaxTreatment>(TAX_TREATMENTS),
  orderReference: text(INVOICE_LIMITS.orderReference),
  leitwegId: text(INVOICE_LIMITS.leitwegId),
  subject: text(INVOICE_LIMITS.subject),
  introText: text(INVOICE_LIMITS.text),
  closingText: text(INVOICE_LIMITS.text),
  lines: listOf(documentLine, DOCUMENT_LIMITS.lines),
  discount: discountCheck,
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  issued: nullable(issued),
  cancels: nullable(cancelledInvoice),
  fieldUpdatedAt: fieldTimestamps(INVOICE_MERGEABLE_FIELDS),
});

/** A cancellation is issued when it is made; a cancellation draft does not come from the app */
const invoiceFile: Check<InvoiceFile> = (v, path) => {
  const inv = documentDiscountFits(invoiceFields(v, path), path);
  return inv.cancels && !inv.issued ? fail(`${path}.issued`, 'a cancellation is always issued') : inv;
};

export const validateDocument: Check<DocumentFile> = variant<DocumentFile>({ quote: quoteFile, invoice: invoiceFile });

/** Reservations the range file keeps (the app keeps fewer); a bound for file content */
const MAX_RESERVATIONS = 100;

const reservation = objectOf<Reservation>({
  number: documentNumber,
  counterKey,
  counter,
  documentId,
  device: (v, path) => (isValidId(v) ? v : fail(path, `expected a device ID, got ${describe(v)}`)),
  at: dateTime,
});

/** Every key once, so that the highest counter of a year is unambiguous */
const counters: Check<NumberingFile['counters']> = (v, path) => {
  const list = listOf(objectOf({ key: counterKey, last: int(0, 999_999_999) }), 500)(v, path);
  const keys = new Set<string>();
  list.forEach((c, i) => {
    if (keys.has(c.key)) fail(`${path}[${i}].key`, 'used twice');
    keys.add(c.key);
  });
  return list;
};

export const validateNumbering: Check<NumberingFile> = objectOf<NumberingFile>({
  schemaVersion: num,
  range: oneOf(NUMBER_RANGES),
  counters,
  reservations: listOf(reservation, MAX_RESERVATIONS),
});

/** A payment is at least one cent and at most the largest amount a file may hold; its content is checked by the form when it is recorded */
const paymentAmount: Check<Cents> = (v, path) => cents(int(1, MAX_PAYMENT_AMOUNT)(v, path));

export const validatePayment: Check<PaymentFile> = objectOf<PaymentFile>({
  schemaVersion: num,
  id: paymentId,
  invoiceId: documentId,
  date: isoDate,
  amount: paymentAmount,
  accountId,
  note: text(PAYMENT_NOTE_LIMIT),
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(PAYMENT_MERGEABLE_FIELDS),
});

/** A decision of the customer on a finalized quote: accepted or declined, with the date it was made (F21) */
export const validateQuoteStatus: Check<QuoteStatusFile> = objectOf<QuoteStatusFile>({
  schemaVersion: num,
  id: quoteStatusId,
  quoteId: documentId,
  decision: oneOf<QuoteDecision>(QUOTE_DECISIONS),
  date: isoDate,
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(QUOTE_STATUS_MERGEABLE_FIELDS),
});

/**
 * A receipt of an expense, read from the file: a file of belege/<year>/ whose name is a receipt name of its type, with a
 * size and a SHA-256 (the name comes from the file, so it is checked before any file is opened), or a link.
 */
const receiptOf: Check<Receipt> = (v, path) => {
  if (!isRecord(v)) return fail(path, `expected an object, got ${describe(v)}`);
  if (v['kind'] === 'link') {
    const url = text(RECEIPT_LINK_MAX_LENGTH)(v['url'], `${path}.url`);
    return isReceiptLink(url) ? { kind: 'link', url } : fail(`${path}.url`, 'expected an http or https link');
  }
  if (v['kind'] !== 'file') return fail(`${path}.kind`, `unknown value ${describe(v['kind'])}`);
  const type = typeof v['type'] === 'string' ? receiptTypeOf(v['type']) : null;
  if (type === null) return fail(`${path}.type`, `not a receipt type: ${describe(v['type'])}`);
  const year = text(4)(v['year'], `${path}.year`);
  if (!isReceiptYear(year)) return fail(`${path}.year`, 'expected a year of four digits');
  const name = text(RECEIPT_NAME_MAX_LENGTH)(v['name'], `${path}.name`);
  if (!isReceiptFileName(name, type)) return fail(`${path}.name`, 'not a receipt file name of its type');
  const size = int(1, RECEIPT_MAX_BYTES)(v['size'], `${path}.size`);
  const sha256 = text(64)(v['sha256'], `${path}.sha256`);
  if (!SHA256.test(sha256)) return fail(`${path}.sha256`, 'expected a SHA-256 in hex');
  return { kind: 'file', year, name, type, size, sha256 };
};

/** An expense is more than 0 and at most the largest amount a file may hold; the form checks it again when it is saved */
const expenseAmount: Check<Cents> = (v, path) => cents(int(1, EXPENSE_LIMITS.maxGross)(v, path));

/** What the business paid for, read with the limits of its form (expenses/, F-Phase 3) */
export const validateExpense: Check<ExpenseFile> = objectOf<ExpenseFile>({
  schemaVersion: num,
  id: expenseId,
  date: isoDate,
  supplier: text(EXPENSE_LIMITS.supplier),
  supplierId: nullable(contactId),
  reference: text(EXPENSE_LIMITS.reference),
  gross: expenseAmount,
  taxTreatment: oneOf(EXPENSE_TAX_TREATMENTS),
  vatRate,
  serviceDate: nullable(isoDate),
  invoiceDate: nullable(isoDate),
  category: text(EXPENSE_LIMITS.category),
  accountId: nullable(accountId),
  note: text(EXPENSE_LIMITS.note),
  receipt: nullable(receiptOf),
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(EXPENSE_MERGEABLE_FIELDS),
});

/** A payout is more than 0 and at most the largest amount a file may hold; the form checks it again when it is saved */
const payoutAmount: Check<Cents> = (v, path) => cents(int(1, PAYOUT_LIMITS.maxAmount)(v, path));

/** The month a payout covers (YYYY-MM), or empty */
const payoutPeriod: Check<string> = (v, path) => {
  const s = text(7)(v, path);
  return s === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(s) ? s : fail(path, 'expected a month (YYYY-MM) or nothing');
};

/** The link to the statement of a payout: https only (it may become an href), or empty */
const statementLink: Check<string> = (v, path) => {
  const s = text(PAYOUT_LIMITS.statementUrl)(v, path);
  return s === '' || isHttpsUrl(s) ? s : fail(path, 'expected an https link or nothing');
};

/** Income without an invoice of kontor, read with the limits of its form (payouts/) */
export const validatePayout: Check<PayoutFile> = objectOf<PayoutFile>({
  schemaVersion: num,
  id: payoutId,
  date: isoDate,
  accountId,
  amount: payoutAmount,
  payerId: contactId,
  period: payoutPeriod,
  taxTreatment: oneOf(PAYOUT_TAX_TREATMENTS),
  vatRate,
  statementUrl: statementLink,
  note: text(PAYOUT_LIMITS.note),
  createdAt: dateTime,
  deletedAt: nullable(dateTime),
  fieldUpdatedAt: fieldTimestamps(PAYOUT_MERGEABLE_FIELDS),
});

/** A dunning claims an amount in cents: not negative, at most the largest amount a file may hold */
const claimAmount: Check<Cents> = (v, path) => cents(int(0, MAX_PAYMENT_AMOUNT)(v, path));

export const validateDunning: Check<DunningFile> = objectOf<DunningFile>({
  schemaVersion: num,
  id: dunningId,
  invoiceId: documentId,
  level: oneOf<DunningLevel>(DUNNING_LEVELS),
  date: isoDate,
  debtor: oneOf<Debtor>(['business', 'consumer']),
  open: paymentAmount,
  interestFrom: isoDate,
  interest: claimAmount,
  flatFee: claimAmount,
  fee: claimAmount,
  payBy: isoDate,
  createdAt: dateTime,
});
