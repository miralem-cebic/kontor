import type { IssuedInfo } from '../../src/domain/invoice';
import { describe, expect, it } from 'vitest';
import { auditLineHash, canonicalJson, chainedLine, integrityFindings, recordSha256, type IntegrityInput } from '../../src/data/integrity';
import { brandId, type DocumentId } from '../../src/data/ids';
import { makeInvoice, makeQuote } from '../../src/data/schema';
import type { AuditEntry, DocumentFile, Reservation } from '../../src/data/types';
import { sha256 } from '../../src/lib/hmac';
import { sampleInvoice, sampleIssued, sampleQuote } from './fixtures';

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = (text: string) => hex(sha256(new TextEncoder().encode(text)));

describe('canonicalJson', () => {
  it('sorts the keys at every level, keeps the order of arrays and leaves out undefined as JSON does', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('keeps a key named __proto__ as data', () => {
    expect(canonicalJson(JSON.parse('{"b":1,"__proto__":{"x":1}}'))).toBe('{"__proto__":{"x":1},"b":1}');
  });
});

describe('recordSha256', () => {
  const issued = (): DocumentFile => ({ ...makeInvoice(brandId('c1'), brandId('a1'), sampleInvoice(), null), issued: { ...sampleIssued(), recordSha256: null } });

  it('is the SHA-256 of the canonical record without its schema version and without the hash itself', () => {
    const doc = issued();
    const { schemaVersion: _v, ...rest } = doc;
    const { recordSha256: _h, ...info } = doc.issued!;
    expect(recordSha256(doc)).toBe(sha(canonicalJson({ ...rest, issued: info })));
  });

  it('does not change with the schema version, the stored hash, the key order or the formatting of the file', () => {
    const doc = issued();
    const hash = recordSha256(doc);
    expect(recordSha256({ ...doc, schemaVersion: 99, issued: { ...doc.issued!, recordSha256: 'f'.repeat(64) } })).toBe(hash);
    expect(recordSha256(JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(doc).reverse()), null, 2)))).toBe(hash);
  });

  it('changes when a price, the date or the snapshot changes', () => {
    const doc = issued();
    const hash = recordSha256(doc);
    const [line] = doc.lines;
    expect(recordSha256({ ...doc, lines: [{ ...line!, unitPrice: line!.unitPrice + 1 }] })).not.toBe(hash);
    expect(recordSha256({ ...doc, date: '2026-10-30' })).not.toBe(hash);
    expect(recordSha256({ ...doc, issued: { ...doc.issued!, snapshot: { ...doc.issued!.snapshot, account: { ...doc.issued!.snapshot.account, name: 'Anderes Konto' } } } })).not.toBe(hash);
  });
});

/* ---------- The audit log ---------- */

const entry = (n: number): AuditEntry => ({ at: `2026-10-0${n}T10:00:00.000Z`, action: 'recordPayment', documentId: brandId('d1'), number: 'RE-2026-0001', files: [], device: 'dev-1', payment: { id: brandId(`p${n}`), date: '2026-10-01', amount: 100 as never } });

/** The lines of a log written by the appender, the first chained to `before` */
function chain(count: number, before: string | null = null): string[] {
  const lines: string[] = [];
  for (let i = 1; i <= count; i++) lines.push(chainedLine(entry(i), lines.at(-1) ?? before));
  return lines;
}

const file = (lines: readonly string[]) => lines.map((l) => `${l}\n`).join('');

const docId = brandId<'DocumentId'>('5f0c4a52-1c33-4d6e-8f3a-2b8d3c4e5f60');
const quoteId = brandId<'DocumentId'>('6a1d5b63-2d44-4e7f-9a4b-3c9e4d5f6a71');

function issuedInvoice(over: { number?: string; recordSha256?: string | null; id?: DocumentId; xml?: IssuedInfo['xml'] } = {}): DocumentFile {
  const number = over.number ?? 'RE-2026-0001';
  return { ...makeInvoice(brandId('c1'), brandId('a1'), sampleInvoice(), null), id: over.id ?? docId, issued: { ...sampleIssued(number), recordSha256: over.recordSha256 ?? null, xml: over.xml ?? null } };
}

const finalizedQuote = (): DocumentFile => ({ ...makeQuote(brandId('c1'), sampleQuote()), id: quoteId, issued: { ...sampleIssued('AN-2026-0001'), recordSha256: null } });

const input = (over: Partial<IntegrityInput> = {}): IntegrityInput => ({
  documents: [],
  changed: [],
  unreadable: [],
  issuedFiles: { invoice: [], quote: [] },
  reservations: { invoice: [], quote: [] },
  audit: { months: [], others: [] },
  fileSha256: null,
  ...over,
});

describe('chainedLine', () => {
  it('adds prev: null to the first line of the log, and the hash of the line before it to every other', () => {
    const [first, second] = chain(2);
    expect(JSON.parse(first!)).toEqual({ ...entry(1), prev: null });
    expect(JSON.parse(second!)).toEqual({ ...entry(2), prev: sha(canonicalJson(JSON.parse(first!))) });
  });

  it('hashes a line that cannot be read as its text', () => {
    expect(auditLineHash('{"at": broken')).toBe(sha('{"at": broken'));
    expect(auditLineHash(' {"b":1, "a":2} ')).toBe(sha('{"a":2,"b":1}'));
  });
});

describe('integrityFindings: the audit chain', () => {
  const log = (...months: [string, string][]) => ({ months: months.map(([month, text]) => ({ month, text })), others: [] });

  it('finds nothing in an intact chain across months, also with lines from before the chain and CRLF line ends', () => {
    const legacy = [JSON.stringify(entry(1)), JSON.stringify(entry(2))];
    const october = chain(3, legacy.at(-1));
    const november = chain(2, october.at(-1));
    expect(integrityFindings(input({ audit: log(['2026-09', file(legacy)], ['2026-10', file(october).replaceAll('\n', '\r\n')], ['2026-11', file(november)]) }))).toEqual([]);
  });

  it('an edited line breaks the chain at the line after it', () => {
    const lines = chain(3);
    lines[1] = lines[1]!.replace('"p2"', '"p9"');
    expect(integrityFindings(input({ audit: log(['2026-10', file(lines)]) }))).toEqual([{ kind: 'auditChainBroken', file: 'audit/2026-10.jsonl', line: 3 }]);
  });

  it('a removed line, a removed first line and a removed month file break the chain', () => {
    const lines = chain(3);
    expect(integrityFindings(input({ audit: log(['2026-10', file([lines[0]!, lines[2]!])]) }))).toEqual([{ kind: 'auditChainBroken', file: 'audit/2026-10.jsonl', line: 2 }]);
    expect(integrityFindings(input({ audit: log(['2026-10', file(lines.slice(1))]) }))).toEqual([{ kind: 'auditChainBroken', file: 'audit/2026-10.jsonl', line: 1 }]);
    const october = chain(2);
    const november = chain(1, october.at(-1));
    const december = chain(1, november.at(-1));
    expect(integrityFindings(input({ audit: log(['2026-10', file(october)], ['2026-12', file(december)]) }))).toEqual([{ kind: 'auditChainBroken', file: 'audit/2026-12.jsonl', line: 1 }]);
  });

  it('a line without prev after the chain began breaks it, and a damaged line is reported as unreadable', () => {
    const lines = chain(2);
    expect(integrityFindings(input({ audit: log(['2026-10', file([...lines, JSON.stringify(entry(3))])]) }))).toEqual([{ kind: 'auditChainBroken', file: 'audit/2026-10.jsonl', line: 3 }]);
    const damaged = [lines[0]!, '{"at":"2026-10-0', chainedLine(entry(3), '{"at":"2026-10-0')];
    expect(integrityFindings(input({ audit: log(['2026-10', file(damaged)]) }))).toEqual([{ kind: 'auditLineUnreadable', file: 'audit/2026-10.jsonl', line: 2 }]);
  });

  it('a file in audit/ that is not a month file is reported (a conflict copy of a sync client)', () => {
    expect(integrityFindings(input({ audit: { months: [], others: ['2026-10 (1).jsonl'] } }))).toEqual([{ kind: 'auditFileUnknown', file: 'audit/2026-10 (1).jsonl' }]);
  });
});

describe('integrityFindings: issued records against the log', () => {
  const issueLine = (over: Record<string, unknown> = {}) =>
    chainedLine({ at: '2026-10-31T10:00:00.000Z', action: 'issue', documentId: docId, number: 'RE-2026-0001', files: [], device: 'dev-1', recordSha256: 'b'.repeat(64), totals: { net: 100, vat: 19, gross: 119 } as never, ...over } as AuditEntry, null);
  const audit = (line: string) => ({ months: [{ month: '2026-10', text: `${line}\n` }], others: [] });
  const files = { invoice: ['RE-2026-0001.pdf'], quote: [] };

  it('finds nothing when the record holds the hash of its line in the log', () => {
    expect(integrityFindings(input({ documents: [issuedInvoice({ recordSha256: 'b'.repeat(64) })], issuedFiles: files, audit: audit(issueLine()) }))).toEqual([]);
  });

  it('reports a record whose hash differs from the log, also when it was removed or the record is a draft again', () => {
    const differs = { kind: 'recordDiffersFromLog', documentId: docId, number: 'RE-2026-0001', file: `documents/${docId}.json` };
    expect(integrityFindings(input({ documents: [issuedInvoice({ recordSha256: 'c'.repeat(64) })], issuedFiles: files, audit: audit(issueLine()) }))).toEqual([differs]);
    expect(integrityFindings(input({ documents: [issuedInvoice({ recordSha256: null })], issuedFiles: files, audit: audit(issueLine()) }))).toEqual([differs]);
    const draft = { ...issuedInvoice(), issued: null };
    expect(integrityFindings(input({ documents: [draft], issuedFiles: files, reservations: { invoice: [], quote: [] }, audit: audit(issueLine()) }))).toContainEqual(differs);
  });

  it('reports an issued record that is gone, unless its file could not be read', () => {
    expect(integrityFindings(input({ audit: audit(issueLine()) }))).toEqual([{ kind: 'recordMissing', documentId: docId, number: 'RE-2026-0001', file: `documents/${docId}.json` }]);
    expect(integrityFindings(input({ audit: audit(issueLine()), unreadable: [`documents/${docId}.json`] }))).toEqual([]);
  });

  it('a line of the log from before the record hash only needs the record to be issued with its number', () => {
    const legacy = issueLine({ recordSha256: undefined, totals: undefined });
    expect(integrityFindings(input({ documents: [issuedInvoice({ recordSha256: null })], issuedFiles: files, audit: audit(legacy) }))).toEqual([]);
    expect(integrityFindings(input({ documents: [issuedInvoice({ number: 'RE-2026-0002' })], issuedFiles: { invoice: ['RE-2026-0002.pdf'], quote: [] }, audit: audit(legacy) }))).toEqual([
      { kind: 'recordDiffersFromLog', documentId: docId, number: 'RE-2026-0001', file: `documents/${docId}.json` },
    ]);
  });

  it('ignores lines that are not about issuing, and lines with an ID that is no valid ID', () => {
    const payment = chainedLine(entry(1), null);
    const odd = issueLine({ documentId: '__proto__' });
    expect(integrityFindings(input({ audit: { months: [{ month: '2026-10', text: `${payment}\n${chainedLine(JSON.parse(odd) as AuditEntry, payment)}\n` }], others: [] } }))).toEqual([]);
  });
});

describe('integrityFindings: records and their PDFs', () => {
  it('reports a record that changed since it was issued', () => {
    expect(integrityFindings(input({ documents: [issuedInvoice()], changed: [docId], issuedFiles: { invoice: ['RE-2026-0001.pdf'], quote: [] } }))).toEqual([
      { kind: 'recordChanged', documentId: docId, number: 'RE-2026-0001', file: `documents/${docId}.json` },
    ]);
  });

  it('reports a missing PDF and a PDF that no issued record owns, per number range', () => {
    const findings = integrityFindings(input({ documents: [issuedInvoice(), finalizedQuote()], issuedFiles: { invoice: ['RE-2026-0002.pdf'], quote: ['AN-2026-0001.pdf'] } }));
    expect(findings).toEqual([
      { kind: 'pdfMissing', documentId: docId, number: 'RE-2026-0001', file: 'documents/issued/RE-2026-0001.pdf' },
      { kind: 'fileUnowned', file: 'documents/issued/RE-2026-0002.pdf' },
    ]);
  });

  it('a PDF reserved for a draft is an interrupted issue, not a stranger', () => {
    const reservation = (documentId: DocumentId): Reservation => ({ number: 'RE-2026-0002', counterKey: '2026', counter: 2, documentId, device: 'dev-1', at: '2026-10-31T10:00:00.000Z' });
    const draft = { ...issuedInvoice({ id: quoteId }), issued: null };
    const files = { invoice: ['RE-2026-0001.pdf', 'RE-2026-0002.pdf'], quote: [] };
    expect(integrityFindings(input({ documents: [issuedInvoice(), draft], issuedFiles: files, reservations: { invoice: [reservation(quoteId)], quote: [] } }))).toEqual([]);
    // reserved for the invoice that is issued with another number: the file is not its
    expect(integrityFindings(input({ documents: [issuedInvoice(), draft], issuedFiles: files, reservations: { invoice: [reservation(docId)], quote: [] } }))).toEqual([{ kind: 'fileUnowned', file: 'documents/issued/RE-2026-0002.pdf' }]);
  });

  it('with the PDFs read, reports one whose SHA-256 is not the one recorded on issue', () => {
    const files = { invoice: ['RE-2026-0001.pdf'], quote: ['AN-2026-0001.pdf'] };
    const documents = [issuedInvoice(), finalizedQuote()];
    expect(integrityFindings(input({ documents, issuedFiles: files, fileSha256: new Map([['documents/issued/RE-2026-0001.pdf', 'a'.repeat(64)], ['documents/quotes/AN-2026-0001.pdf', 'a'.repeat(64)]]) }))).toEqual([]);
    expect(integrityFindings(input({ documents, issuedFiles: files, fileSha256: new Map([['documents/issued/RE-2026-0001.pdf', 'a'.repeat(64)], ['documents/quotes/AN-2026-0001.pdf', 'd'.repeat(64)]]) }))).toEqual([
      { kind: 'pdfChanged', documentId: quoteId, number: 'AN-2026-0001', file: 'documents/quotes/AN-2026-0001.pdf' },
    ]);
  });

  it('checks the XML of an invoice like its PDF', () => {
    const documents = [issuedInvoice({ xml: { file: 'RE-2026-0001.xml', sha256: 'e'.repeat(64) } })];
    const both = { invoice: ['RE-2026-0001.pdf', 'RE-2026-0001.xml'], quote: [] };
    const hashes = (xml: string) => new Map([['documents/issued/RE-2026-0001.pdf', 'a'.repeat(64)], ['documents/issued/RE-2026-0001.xml', xml.repeat(64)]]);
    const found = { documentId: docId, number: 'RE-2026-0001', file: 'documents/issued/RE-2026-0001.xml' };
    expect(integrityFindings(input({ documents, issuedFiles: both, fileSha256: hashes('e') }))).toEqual([]);
    expect(integrityFindings(input({ documents, issuedFiles: both, fileSha256: hashes('f') }))).toEqual([{ kind: 'xmlChanged', ...found }]);
    expect(integrityFindings(input({ documents, issuedFiles: { invoice: ['RE-2026-0001.pdf'], quote: [] } }))).toEqual([{ kind: 'xmlMissing', ...found }]);
    // an XML the record does not know is a stranger
    expect(integrityFindings(input({ documents: [issuedInvoice()], issuedFiles: both }))).toEqual([{ kind: 'fileUnowned', file: 'documents/issued/RE-2026-0001.xml' }]);
  });
});
