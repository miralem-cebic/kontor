import { sha256 } from '../lib/hmac';
import type { IssuedFileRef } from '../domain/invoice';
import type { DocumentId } from './ids';
import type { AuditLog } from './repository';
import { ISSUED_DIRS, NUMBER_RANGES, type DocumentFile, type NumberRange, type Reservation } from './types';
import { isRecord, isValidId } from './validate';

// Integrity of what was issued (ADR 0009): the hash of an issued record, the chain of the audit log, and the check of
// both against the folder. Pure functions; app/integrity.ts reads the folder for them.

const SHA256 = /^[0-9a-f]{64}$/;
const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** JSON with the keys of every object sorted and no whitespace: the same value always gives the same text */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/** The SHA-256 of the text in UTF-8, as 64 hex digits */
export const sha256OfText = (text: string): string => toHex(sha256(new TextEncoder().encode(text)));

/**
 * The hash of an issued record: the SHA-256 of its canonical JSON without `schemaVersion` and without
 * `issued.recordSha256`. It is computed from the file content before migration, so that a later version of the format
 * does not change it, and from the record as written when it is issued.
 */
export function recordSha256(record: unknown): string {
  if (!isRecord(record)) return sha256OfText(canonicalJson(record));
  const { schemaVersion: _version, issued, ...rest } = record;
  if (!isRecord(issued)) return sha256OfText(canonicalJson({ ...rest, issued }));
  const { recordSha256: _hash, ...info } = issued;
  return sha256OfText(canonicalJson({ ...rest, issued: info }));
}

/** The hash a line of the audit log is chained with: of its canonical JSON, or of its text when it is no JSON */
export function auditLineHash(line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return sha256OfText(line);
  }
  return sha256OfText(canonicalJson(parsed));
}

/** The line written for an entry: the entry with `prev`, the hash of the line before it, null for the first line of the log */
export const chainedLine = (entry: object, previous: string | null): string => JSON.stringify({ ...entry, prev: previous === null ? null : auditLineHash(previous) });

/** The lines of a file of the log that are not blank, with their number in the file (from 1); a CR before the LF is no part of a line */
export function auditLines(text: string): { text: string; line: number }[] {
  return text.split('\n').flatMap((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    return line.trim() ? [{ text: line, line: i + 1 }] : [];
  });
}

/* ---------- The check ---------- */

/**
 * What the check finds. `recordChanged`: the record does not match its own hash; `recordDiffersFromLog`: it is not
 * the record the audit log says was issued (another hash, another number, a draft again); `recordMissing`: the log
 * says it was issued, the folder has no record; `pdfMissing`, `pdfChanged`: the PDF of an issued record is gone or
 * has another SHA-256; `xmlMissing`, `xmlChanged`: the same for its XRechnung; `fileUnowned`: a file in documents/issued/ or documents/quotes/ that no issued record owns;
 * `auditFileUnknown`: a file in audit/ that is no month file (a conflict copy of a sync client); `auditLineUnreadable`,
 * `auditChainBroken`: a line of the log that cannot be read, or whose `prev` is not the line before it.
 */
export type IntegrityFinding =
  | { kind: 'recordChanged' | 'recordDiffersFromLog' | 'recordMissing' | 'pdfMissing' | 'pdfChanged' | 'xmlMissing' | 'xmlChanged'; documentId: DocumentId; number: string; file: string }
  | { kind: 'fileUnowned' | 'auditFileUnknown'; file: string }
  | { kind: 'auditLineUnreadable' | 'auditChainBroken'; file: string; line: number };

export interface IntegrityInput {
  /** The documents as the folder holds them */
  documents: readonly DocumentFile[];
  /** The issued documents whose file did not match their record hash when it was read */
  changed: readonly DocumentId[];
  /** The paths of the files that could not be read at all (LoadIssue); their records are not missing */
  unreadable: readonly string[];
  /** The names of the files in the folder of PDFs of each range */
  issuedFiles: Readonly<Record<NumberRange, readonly string[]>>;
  /** The reservations of each range file */
  reservations: Readonly<Record<NumberRange, readonly Reservation[]>>;
  audit: AuditLog;
  /** The SHA-256 of the files of issued documents by their path (`issuedPath`), or null when they were not read */
  fileSha256: ReadonlyMap<string, string> | null;
}

const recordPath = (id: DocumentId) => `documents/${id}.json`;
/** The path of a file of an issued document in the company folder */
export const issuedPath = (range: NumberRange, file: string) => `documents/${ISSUED_DIRS[range]}/${file}`;

/** A line of the log about issuing (issue, cancel, issueQuote), with what the check needs of it, or null */
function issueLine(entry: Record<string, unknown>): { documentId: DocumentId; number: string; recordSha256: string | null } | null {
  const { action, documentId, number, recordSha256 } = entry;
  if (action !== 'issue' && action !== 'cancel' && action !== 'issueQuote') return null;
  if (!isValidId(documentId) || typeof number !== 'string') return null;
  return { documentId: documentId as DocumentId, number, recordSha256: typeof recordSha256 === 'string' && SHA256.test(recordSha256) ? recordSha256 : null };
}

/** The chain of the log across its month files, in order, and its lines about issuing */
function auditFindings(log: AuditLog): { findings: IntegrityFinding[]; issues: NonNullable<ReturnType<typeof issueLine>>[] } {
  const findings: IntegrityFinding[] = log.others.map((name) => ({ kind: 'auditFileUnknown', file: `audit/${name}` }));
  const issues: NonNullable<ReturnType<typeof issueLine>>[] = [];
  let previous: string | null = null;
  // lines written before the chain have no prev; once a line has one, every line after it must have one
  let chained = false;
  for (const { month, text } of log.months) {
    const file = `audit/${month}.jsonl`;
    for (const { text: line, line: number } of auditLines(text)) {
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        entry = undefined;
      }
      if (!isRecord(entry)) findings.push({ kind: 'auditLineUnreadable', file, line: number });
      else if ('prev' in entry || chained) {
        chained = true;
        if (entry['prev'] !== (previous === null ? null : auditLineHash(previous))) findings.push({ kind: 'auditChainBroken', file, line: number });
      }
      const issued = isRecord(entry) ? issueLine(entry) : null;
      if (issued) issues.push(issued);
      previous = line;
    }
  }
  return { findings, issues };
}

/** Everything the check finds, in this order: the records, their files, the log */
export function integrityFindings(input: IntegrityInput): IntegrityFinding[] {
  const byId = new Map(input.documents.map((d) => [d.id, d]));
  const findings: IntegrityFinding[] = [];

  for (const id of input.changed) {
    const doc = byId.get(id);
    if (doc?.issued) findings.push({ kind: 'recordChanged', documentId: id, number: doc.issued.number, file: recordPath(id) });
  }

  const audit = auditFindings(input.audit);
  const unreadable = new Set(input.unreadable);
  for (const line of audit.issues) {
    const doc = byId.get(line.documentId);
    const found = { documentId: line.documentId, number: line.number, file: recordPath(line.documentId) };
    if (!doc) {
      if (!unreadable.has(found.file)) findings.push({ kind: 'recordMissing', ...found });
    } else if (doc.issued?.number !== line.number || (line.recordSha256 !== null && doc.issued.recordSha256 !== line.recordSha256)) {
      findings.push({ kind: 'recordDiffersFromLog', ...found });
    }
  }

  for (const range of NUMBER_RANGES) {
    const listed = new Set(input.issuedFiles[range]);
    const owned = new Set<string>();
    for (const doc of input.documents) {
      if (doc.kind !== range || !doc.issued) continue;
      const { number, pdf, xml } = doc.issued;
      const check = (ref: IssuedFileRef, missing: 'pdfMissing' | 'xmlMissing', changed: 'pdfChanged' | 'xmlChanged') => {
        owned.add(ref.file);
        const found = { documentId: doc.id, number, file: issuedPath(range, ref.file) };
        if (!listed.has(ref.file)) findings.push({ kind: missing, ...found });
        else if (input.fileSha256 && input.fileSha256.get(found.file) !== ref.sha256) findings.push({ kind: changed, ...found });
      };
      check(pdf, 'pdfMissing', 'pdfChanged');
      if (xml) check(xml, 'xmlMissing', 'xmlChanged');
    }
    // a file of an interrupted issue: written for a number reserved for a document that is not issued yet
    const interrupted = (file: string) => input.reservations[range].some((r) => (`${r.number}.pdf` === file || `${r.number}.xml` === file) && !byId.get(r.documentId)?.issued);
    for (const file of input.issuedFiles[range]) if (!owned.has(file) && !interrupted(file)) findings.push({ kind: 'fileUnowned', file: issuedPath(range, file) });
  }

  return [...findings, ...audit.findings];
}
