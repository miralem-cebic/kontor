import type { Result } from './result';
import type { DocumentId } from './ids';
import type { AuditEntry, BackupSnapshot, CompanyFile, ContactFile, DocumentFile, DunningFile, ExpenseFile, ItemFile, NumberingFile, NumberRange, PaymentFile, PayoutFile, QuoteStatusFile } from './types';

/** A file of the folder for the exit archive: its path, its size, and its bytes when they are needed */
export interface FolderFile {
  path: string;
  size: number;
  read: () => Promise<Uint8Array<ArrayBuffer>>;
}

export interface BackupInfo {
  /** The day (or other name) of the backup, without the ending */
  name: string;
  /** The file name: `<name>.jsonl.gz`, or `<name>.json` for a backup of an earlier version (#93) */
  file: string;
  lastModified: number;
  size: number;
}

/** A file that could not be read; the rest was loaded */
export interface LoadIssue {
  file: string;
  message: string;
}

/** The audit log as the folder holds it: the month files (audit/<YYYY-MM>.jsonl) in order, and the names of any other files in audit/ */
export interface AuditLog {
  months: { month: string; text: string }[];
  others: string[];
}

/** A failed storage operation: what went wrong, and the exception it came from (if any) */
export interface StorageError {
  kind: StorageErrorKind;
  cause: unknown;
}

/**
 * `conflict`: another writer got there first (a number or an issued file that exists already); nothing was overwritten.
 * `locked`: another program holds the file (Excel, a virus scanner, the sync client); trying again later usually works.
 */
export type StorageErrorKind = 'permission' | 'notFound' | 'quota' | 'locked' | 'newerSchema' | 'invalid' | 'conflict' | 'other';

/**
 * Storage of one company folder. The UI and the store only know this interface, not the folder of files;
 * only `data/fs/` talks to the File System Access API.
 *
 * Every operation returns a result: a failure is a value the caller has to handle.
 * `saveCompany` and `saveContact` check before writing whether the file was changed by someone else in the
 * meantime; they merge in that case and return the state that was actually written.
 */
export interface Repository {
  /** Name of the folder, for display */
  readonly label: string;
  /** Does the folder contain a company.json? */
  hasCompany(): Promise<Result<boolean, StorageError>>;
  /** Is the folder empty (ignoring hidden files)? */
  isEmpty(): Promise<Result<boolean, StorageError>>;
  readCompany(): Promise<Result<CompanyFile, StorageError>>;
  /** Writes a new company: the given assets first, company.json last, so that a folder counts as set up only when complete */
  createCompany(company: CompanyFile, assets: readonly Asset[]): Promise<Result<CompanyFile, StorageError>>;
  saveCompany(company: CompanyFile): Promise<Result<CompanyFile, StorageError>>;
  /** Writes assets/<name>. An existing file of that name is kept: asset names contain their hash. */
  writeAsset(asset: Asset): Promise<Result<void, StorageError>>;
  readAsset(name: string): Promise<Result<File, StorageError>>;
  /**
   * Every file of the folder, nested ones included, with its path and size; hidden and temporary files are left out
   * (F12). The bytes are read by `read`, one file at a time, so that the whole folder is never in memory (#80).
   */
  listFolder(): Promise<Result<FolderFile[], StorageError>>;
  /** Writes belege/<year>/<name>. The same content under that name is kept; other content is a conflict: a receipt is never overwritten. */
  writeReceipt(year: string, name: string, data: Uint8Array): Promise<Result<void, StorageError>>;
  /** Reads belege/<year>/<name>; the year and the name come from the expense file, so they are checked first */
  readReceipt(year: string, name: string): Promise<Result<File, StorageError>>;
  /** All contacts, deleted ones included. A broken file is left out and reported; it does not stop the others. */
  loadContacts(): Promise<Result<{ contacts: ContactFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes contacts/<id>.json, with the same conflict check and merge as `saveCompany` */
  saveContact(contact: ContactFile): Promise<Result<ContactFile, StorageError>>;
  /** All items of the catalogue, deleted ones included; a broken file is reported like a contact */
  loadItems(): Promise<Result<{ items: ItemFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes items/<id>.json, with the same conflict check and merge as `saveCompany` */
  saveItem(item: ItemFile): Promise<Result<ItemFile, StorageError>>;
  /**
   * All quotes and invoices, deleted ones included; a broken file is reported like a contact. `changed`: the issued
   * documents whose file no longer matches the hash of the record written on issue (ADR 0009); they are loaded anyway.
   */
  loadDocuments(): Promise<Result<{ documents: DocumentFile[]; issues: LoadIssue[]; changed: DocumentId[] }, StorageError>>;
  /**
   * Writes documents/<id>.json, with the same conflict check and merge as `saveCompany`; a quote never merges with an
   * invoice. An issued invoice or a finalized quote in the folder is never overwritten, not even with itself: a draft
   * or the issued document saved over it gets the one in the folder back, and one issued with another number stops the
   * save (`conflict`).
   */
  saveDocument(document: DocumentFile): Promise<Result<DocumentFile, StorageError>>;
  /** All payments, deleted ones included; a broken file is reported like a contact */
  loadPayments(): Promise<Result<{ payments: PaymentFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes payments/<id>.json, with the same conflict check and merge as `saveCompany` */
  savePayment(payment: PaymentFile): Promise<Result<PaymentFile, StorageError>>;
  /** All decisions on quotes, removed ones included; a broken file is reported like a contact */
  loadQuoteStatuses(): Promise<Result<{ quoteStatuses: QuoteStatusFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes quoteStatus/<id>.json, with the same conflict check and merge as `savePayment` */
  saveQuoteStatus(quoteStatus: QuoteStatusFile): Promise<Result<QuoteStatusFile, StorageError>>;
  /** All expenses, removed ones included; a broken file is reported like a contact */
  loadExpenses(): Promise<Result<{ expenses: ExpenseFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes expenses/<id>.json, with the same conflict check and merge as `saveItem` */
  saveExpense(expense: ExpenseFile): Promise<Result<ExpenseFile, StorageError>>;
  /** All payouts, removed ones included; a broken file is reported like a contact */
  loadPayouts(): Promise<Result<{ payouts: PayoutFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes payouts/<id>.json, with the same conflict check and merge as `saveExpense` */
  savePayout(payout: PayoutFile): Promise<Result<PayoutFile, StorageError>>;
  /** All dunnings, a broken file is reported like a contact */
  loadDunnings(): Promise<Result<{ dunnings: DunningFile[]; issues: LoadIssue[] }, StorageError>>;
  /** Writes dunnings/<id>.json. A dunning is never changed: the file that is there wins over a different one with the same ID. */
  saveDunning(dunning: DunningFile): Promise<Result<DunningFile, StorageError>>;
  /** numbering/<range>.json, or null when no number of that range was given yet */
  readNumbering(range: NumberRange): Promise<Result<NumberingFile | null, StorageError>>;
  /** Writes the range file and reads it back: what holds after the write, in case another device wrote at the same time */
  writeNumbering(file: NumberingFile): Promise<Result<NumberingFile, StorageError>>;
  /** The names of the PDFs of a range: documents/issued/ for invoices, documents/quotes/ for quotes */
  listIssuedFiles(range: NumberRange): Promise<Result<string[], StorageError>>;
  /** Writes the PDF of a range once: an existing file of that name is never replaced (`conflict`) */
  writeIssuedFile(range: NumberRange, name: string, data: Uint8Array): Promise<Result<void, StorageError>>;
  readIssuedFile(range: NumberRange, name: string): Promise<Result<Uint8Array, StorageError>>;
  /**
   * Adds a line to audit/<YYYY-MM>.jsonl, with `prev`: the hash of the line before it in the log (ADR 0009). Appends
   * run one at a time, and each reads the file right before writing it, so that none is lost to another (#73).
   */
  appendAudit(month: string, entry: AuditEntry): Promise<Result<void, StorageError>>;
  /** Every file of audit/, read in turn with the appends */
  readAuditLog(): Promise<Result<AuditLog, StorageError>>;
  /** Writes backups/<name>.jsonl.gz: one compact JSON line per record, gzipped, written as it is made (#93) */
  writeBackup(name: string, snapshot: BackupSnapshot): Promise<Result<void, StorageError>>;
  /** The backups, newest name first, in both formats */
  listBackups(): Promise<Result<BackupInfo[], StorageError>>;
  /** Physical removal of a backup file (`BackupInfo.file`): only maintenance.ts calls it, for backups beyond the retention */
  removeBackup(file: string): Promise<Result<void, StorageError>>;
  /**
   * The secret of this folder that signs the emergency copy in the browser (32 bytes, `.kontor/emergency-copy.key`),
   * made on first use. Other pages under file:// share the browser's storage, but not the folder (#69).
   */
  copyKey(): Promise<Result<Uint8Array, StorageError>>;
}

/** Another writer got there first; thrown inside the repository and returned as `conflict` */
export class ConflictError extends Error {
  override name = 'ConflictError';
}

export interface Asset {
  name: string;
  data: Blob;
}

export function classifyError(e: unknown): StorageErrorKind {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return 'permission';
    if (e.name === 'NotFoundError') return 'notFound';
    if (e.name === 'QuotaExceededError') return 'quota';
    // the file is open in another program or being replaced by the sync client right now
    if (e.name === 'NoModificationAllowedError' || e.name === 'NotReadableError' || e.name === 'InvalidStateError') return 'locked';
  }
  if (e instanceof Error && e.name === 'NewerSchemaError') return 'newerSchema';
  if (e instanceof Error && e.name === 'ConflictError') return 'conflict';
  if (e instanceof Error && (e.name === 'InvalidFileError' || e.name === 'UnsafeFileNameError' || e instanceof SyntaxError)) return 'invalid';
  return 'other';
}
