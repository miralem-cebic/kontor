import { beforeEach, describe, expect, it } from 'vitest';
import { checkFolder, type FolderRecords } from '../../src/app/integrity';
import { issue, type IssueContext } from '../../src/app/issue';
import { FsRepository } from '../../src/data/fs/FsRepository';
import { writeFile } from '../../src/data/fs/jsonFile';
import { MemDir, MemFile } from '../../src/data/fs/memoryFs';
import type { DocumentId } from '../../src/data/ids';
import { must } from '../../src/data/result';
import { makeContact, makeInvoice } from '../../src/data/schema';
import type { CompanyFile, ContactFile, DocumentFile, InvoiceFile } from '../../src/data/types';
import { sampleCompany, sampleContact, sampleInvoice } from './fixtures';

// The integrity check on an in-memory company folder written by the issue flow (ADR 0009): what it reads, in which
// order, and what it finds after the folder was changed behind kontor's back.

let root: MemDir;
let repo: FsRepository;
let company: CompanyFile;
let customer: ContactFile;
let documents: Map<DocumentId, DocumentFile>;

beforeEach(async () => {
  root = new MemDir('Muster Design');
  repo = new FsRepository(root.asHandle());
  company = sampleCompany();
  must(await repo.createCompany(company, []));
  customer = makeContact(sampleContact());
  documents = new Map();
});

const issueCtx = (): IssueContext => ({ repo, company, contacts: new Map([[customer.id, customer]]), documents, payments: new Map(), logo: null, device: 'device-1', now: new Date('2026-10-31T10:00:00Z') });

/** Issues a new invoice and keeps it in the documents, as the store does */
async function issued(): Promise<InvoiceFile> {
  const draft = makeInvoice(customer.id, company.bank.defaultAccountId, sampleInvoice(), null);
  must(await repo.saveDocument(draft));
  documents.set(draft.id, draft);
  const r = await issue(draft.id, issueCtx());
  if (!r.ok) throw new Error(`issue failed: ${r.failure}`);
  documents.set(r.document.id, r.document);
  return r.document;
}

const records = (changed: DocumentId[] = []): (() => FolderRecords) => () => ({ documents: [...documents.values()], changed, unreadable: [] });
const issuedDir = async () => (await root.getDirectoryHandle('documents')).getDirectoryHandle('issued');

describe('checkFolder', () => {
  it('finds nothing in a folder as kontor wrote it, with or without reading the PDFs', async () => {
    await issued();
    await issued();
    expect(must(await checkFolder(repo, records(), false))).toEqual([]);
    expect(must(await checkFolder(repo, records(), true))).toEqual([]);
  });

  it('a replaced PDF is found when the PDFs are read', async () => {
    const inv = await issued();
    ((await (await issuedDir()).getFileHandle('RE-2026-0001.pdf')) as MemFile).content = new Blob(['%PDF-1.7 another file']);
    expect(must(await checkFolder(repo, records(), false))).toEqual([]);
    expect(must(await checkFolder(repo, records(), true))).toEqual([{ kind: 'pdfChanged', documentId: inv.id, number: 'RE-2026-0001', file: 'documents/issued/RE-2026-0001.pdf' }]);
  });

  it('a replaced XML is found when the files are read', async () => {
    const inv = await issued();
    ((await (await issuedDir()).getFileHandle('RE-2026-0001.xml')) as MemFile).content = new Blob(['<other/>']);
    expect(must(await checkFolder(repo, records(), true))).toEqual([{ kind: 'xmlChanged', documentId: inv.id, number: 'RE-2026-0001', file: 'documents/issued/RE-2026-0001.xml' }]);
  });

  it('finds a changed record, a deleted PDF, a stranger in documents/issued/, an edited line of the log and a conflict copy', async () => {
    const first = await issued();
    await issued();
    const pdfs = await issuedDir();
    await pdfs.removeEntry('RE-2026-0001.pdf');
    await writeFile(pdfs.asHandle(), 'RE-2026-0099.pdf', '%PDF');
    const audit = await root.getDirectoryHandle('audit');
    const log = await (await (await audit.getFileHandle('2026-10.jsonl')).getFile()).text();
    await writeFile(audit.asHandle(), '2026-10.jsonl', log.replace('"device":"device-1"', '"device":"device-9"'));
    await writeFile(audit.asHandle(), '2026-10 (1).jsonl', log);
    expect(must(await checkFolder(repo, records([first.id]), false))).toEqual([
      { kind: 'recordChanged', documentId: first.id, number: 'RE-2026-0001', file: `documents/${first.id}.json` },
      { kind: 'pdfMissing', documentId: first.id, number: 'RE-2026-0001', file: 'documents/issued/RE-2026-0001.pdf' },
      { kind: 'fileUnowned', file: 'documents/issued/RE-2026-0099.pdf' },
      { kind: 'auditFileUnknown', file: 'audit/2026-10 (1).jsonl' },
      { kind: 'auditChainBroken', file: 'audit/2026-10.jsonl', line: 2 },
    ]);
  });

  it('takes the documents after it read the log, so that an invoice issued meanwhile is no finding', async () => {
    await issued();
    const read = repo.readAuditLog.bind(repo);
    repo.readAuditLog = async () => {
      // another action issues an invoice while the check starts: PDF, record and log line are written before the log is read
      await issued();
      return read();
    };
    expect(must(await checkFolder(repo, records(), false))).toEqual([]);
  });

  it('reports a folder it cannot read as a failure, not as findings', async () => {
    await issued();
    repo.listIssuedFiles = async () => ({ ok: false, error: { kind: 'locked', cause: new Error('busy') } });
    expect(await checkFolder(repo, records(), false)).toMatchObject({ ok: false, error: { kind: 'locked' } });
  });
});
