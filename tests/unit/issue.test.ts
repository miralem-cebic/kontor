import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';
import { cancel, issue, issueQuote, type IssueContext } from '../../src/app/issue';
import { FsRepository } from '../../src/data/fs/FsRepository';
import { MemDir } from '../../src/data/fs/memoryFs';
import { cancellationId, type DocumentId } from '../../src/data/ids';
import { err, must } from '../../src/data/result';
import { makeContact, makeInvoice, makePayment, makeQuote } from '../../src/data/schema';
import { nextVersionOf, type CompanyFile, type ContactFile, type DocumentFile, type InvoiceFile, type QuoteFile } from '../../src/data/types';
import { auditLineHash, recordSha256 } from '../../src/data/integrity';
import { documentTotals } from '../../src/domain/document';
import { invoiceTotals } from '../../src/domain/invoice';
import { basisPoints, cents, quantity } from '../../src/domain/money';
import type { PaymentFile } from '../../src/data/types';
import { sha256Hex } from '../../src/lib/sha256';
import { sampleCompany, sampleContact, sampleInvoice, sampleIssued, sampleLine, sampleQuote } from './fixtures';

let root: MemDir;
let repo: FsRepository;
let company: CompanyFile;
let customer: ContactFile;
let documents: Map<string, DocumentFile>;

beforeEach(async () => {
  root = new MemDir('Muster Design');
  repo = new FsRepository(root.asHandle());
  company = sampleCompany();
  must(await repo.createCompany(company, []));
  customer = makeContact(sampleContact());
  documents = new Map();
});

const ctx = (over: Partial<IssueContext> = {}): IssueContext => ({
  repo,
  company,
  contacts: new Map([[customer.id, customer]]),
  documents,
  payments: new Map(),
  logo: null,
  device: 'device-1',
  now: new Date('2026-10-31T10:00:00Z'),
  ...over,
});

/** A saved draft in the folder and in the documents of the context */
async function draft(over: Parameters<typeof sampleInvoice>[0] = {}): Promise<InvoiceFile> {
  const inv = makeInvoice(customer.id, company.bank.defaultAccountId, sampleInvoice(over), null);
  must(await repo.saveDocument(inv));
  documents.set(inv.id, inv);
  return inv;
}

/** Issues and keeps the result in the documents, as the store does */
async function issueOk(id: DocumentId, over: Partial<IssueContext> = {}): Promise<InvoiceFile> {
  const r = await issue(id, ctx(over));
  if (!r.ok) throw new Error(`issue failed: ${r.failure}`);
  documents.set(r.document.id, r.document);
  return r.document;
}

const text = async (dir: MemDir, name: string) => (await (await dir.getFileHandle(name)).getFile()).text();

describe('issue', () => {
  it('gives the first number, writes the PDF once with its hash, the range file and the audit entry', async () => {
    const inv = await draft();
    const issued = await issueOk(inv.id);
    expect(issued.issued).toMatchObject({ number: 'RE-2026-0001', counter: 1, counterKey: '2026', issuedAt: '2026-10-31T10:00:00.000Z', pdf: { file: 'RE-2026-0001.pdf' } });
    expect(issued.issued?.snapshot.customer.name).toBe('Kunde GmbH');
    expect(issued.issued?.snapshot.account).toEqual({ kind: 'bank', name: 'Geschäftskonto', holder: 'Erika Mustermann', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' });

    // the PDF in documents/issued/ matches its hash; it is the invoice with its number, without the draft mark
    const bytes = must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'));
    expect(await sha256Hex(bytes.slice())).toBe(issued.issued?.pdf.sha256);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getTitle()).toBe('Rechnung – RE-2026-0001 – Kunde GmbH – 31.10.2026');

    // the record in the folder is issued
    const loaded = must(await new FsRepository(root.asHandle()).loadDocuments());
    expect(loaded.documents).toEqual([issued]);
    // the record has the hash of the file as written, and the next load finds it unchanged (ADR 0009)
    expect(issued.issued?.recordSha256).toBe(recordSha256(JSON.parse(await text(await root.getDirectoryHandle('documents'), `${inv.id}.json`))));
    expect(loaded.changed).toEqual([]);

    const range = must(await repo.readNumbering('invoice'));
    expect(range?.counters).toEqual([{ key: '2026', last: 1 }]);
    expect(range?.reservations).toEqual([{ number: 'RE-2026-0001', counterKey: '2026', counter: 1, documentId: inv.id, device: 'device-1', at: '2026-10-31T10:00:00.000Z' }]);
    const audit = JSON.parse((await text(await root.getDirectoryHandle('audit'), '2026-10.jsonl')).trim()) as Record<string, unknown>;
    const totals = invoiceTotals(issued, false);
    expect(totals.tax).toBeGreaterThan(0);
    expect(audit).toEqual({
      at: '2026-10-31T10:00:00.000Z',
      action: 'issue',
      documentId: inv.id,
      number: 'RE-2026-0001',
      files: [
        { file: 'RE-2026-0001.pdf', sha256: issued.issued?.pdf.sha256 },
        { file: 'RE-2026-0001.xml', sha256: issued.issued?.xml?.sha256 },
      ],
      device: 'device-1',
      recordSha256: issued.issued?.recordSha256,
      totals: { net: totals.net, vat: totals.tax, gross: totals.gross },
      prev: null,
    });
  });

  it('writes the XRechnung beside the PDF, with its hash', async () => {
    const issued = await issueOk((await draft()).id);
    expect(issued.issued?.xml?.file).toBe('RE-2026-0001.xml');
    const bytes = must(await repo.readIssuedFile('invoice', 'RE-2026-0001.xml'));
    expect(await sha256Hex(bytes.slice())).toBe(issued.issued?.xml?.sha256);
    const xml = new TextDecoder().decode(bytes);
    expect(xml).toContain('<ram:ID>RE-2026-0001</ram:ID>');
    expect(xml).toContain('<ram:GrandTotalAmount>1585.38</ram:GrandTotalAmount>');
  });

  it('issues an invoice that cannot be an XRechnung with its PDF only', async () => {
    customer = makeContact(sampleContact({ contact: { email: '', phone: '' } }));
    const issued = await issueOk((await draft()).id);
    expect(issued.issued?.xml).toBeNull();
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf']);
  });

  it('writes the XRechnung of a cancellation, which names the invoice', async () => {
    const inv = await issueOk((await draft()).id);
    const r = await cancel(inv.id, ctx());
    if (!r.ok) throw new Error(r.failure);
    expect(r.document.issued?.xml?.file).toBe('RE-2026-0002.xml');
    const xml = new TextDecoder().decode(must(await repo.readIssuedFile('invoice', 'RE-2026-0002.xml')));
    expect(xml).toContain('<ram:TypeCode>384</ram:TypeCode>');
    expect(xml).toContain('<ram:IssuerAssignedID>RE-2026-0001</ram:IssuerAssignedID>');
  });

  it('stops when an XML of the number is not the one of this invoice', async () => {
    const inv = await draft();
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'permission' });
    repo.saveDocument = save;
    const dir = await (await root.getDirectoryHandle('documents')).getDirectoryHandle('issued');
    const w = await (await dir.getFileHandle('RE-2026-0001.xml')).createWritable();
    await w.write('<other/>');
    await w.close();
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'fileDiffers' });
    expect(new TextDecoder().decode(must(await repo.readIssuedFile('invoice', 'RE-2026-0001.xml')))).toBe('<other/>');
  });

  it('the audit entry of a small business has its totals without VAT', async () => {
    company = sampleCompany({ tax: { ...sampleCompany().tax, vat: { kind: 'smallBusiness' } } });
    const issued = await issueOk((await draft()).id);
    const audit = JSON.parse((await text(await root.getDirectoryHandle('audit'), '2026-10.jsonl')).trim()) as { totals: unknown };
    const net = invoiceTotals(issued, true).net;
    expect(audit.totals).toEqual({ net, vat: 0, gross: net });
  });

  it('numbers follow each other and start again every year, by the invoice date', async () => {
    const a = await issueOk((await draft()).id);
    const b = await issueOk((await draft()).id);
    const c = await issueOk((await draft({ date: '2027-01-04' })).id);
    const d = await issueOk((await draft({ date: '2026-12-30' })).id);
    expect([a, b, c, d].map((i) => i.issued?.number)).toEqual(['RE-2026-0001', 'RE-2026-0002', 'RE-2027-0001', 'RE-2026-0003']);
  });

  it('without a year in the pattern the counter runs on across years', async () => {
    company = sampleCompany({ invoiceDefaults: { ...sampleCompany().invoiceDefaults, numberPattern: 'R{NNN}', quotePattern: 'A{NNN}', paymentTermDays: 14, footer: '' } });
    const a = await issueOk((await draft({ date: '2026-12-30' })).id);
    const b = await issueOk((await draft({ date: '2027-01-04' })).id);
    expect([a.issued?.number, b.issued?.number]).toEqual(['R001', 'R002']);
  });

  it('a range file that fell behind does not lead to a number given twice', async () => {
    await issueOk((await draft()).id);
    await issueOk((await draft()).id);
    // the range file is replaced by an old copy (for example by a sync client): it knows only the first number
    const range = must(await repo.readNumbering('invoice'));
    must(await repo.writeNumbering({ ...range!, counters: [{ key: '2026', last: 1 }], reservations: range!.reservations.slice(0, 1) }));
    const third = await issueOk((await draft()).id);
    expect(third.issued?.number).toBe('RE-2026-0003');
  });

  it('stops when the next number exists as a file already, and writes nothing', async () => {
    must(await repo.writeIssuedFile('invoice', 'RE-2026-0001.pdf', new Uint8Array([1, 2, 3])));
    const inv = await draft();
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'numberTaken' });
    expect(must(await repo.readNumbering('invoice'))).toBeNull();
  });

  it('a number that exists as an XML only is taken as well', async () => {
    must(await repo.writeIssuedFile('invoice', 'RE-2026-0001.xml', new Uint8Array([1])));
    expect(await issue((await draft()).id, ctx())).toEqual({ ok: false, failure: 'numberTaken' });
  });

  it('refuses a draft that is not complete', async () => {
    const inv = await draft({ lines: [] });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.readNumbering('invoice'))).toBeNull();
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
  });

  it('checks a service not taxable in Germany of a small business as the editor does: no small amount invoice without an address', async () => {
    company = sampleCompany({ tax: { taxNumber: '12/345/67890', vatId: '', vat: { kind: 'smallBusiness' }, business: { kind: 'freelance' } } });
    customer = makeContact(sampleContact({ address: null }));
    // 100 € without VAT: a small amount invoice (§ 33 UStDV) only for "no VAT, § 19", not for § 3a UStG
    const inv = await draft({ taxTreatment: 'notTaxable', lines: [sampleLine({ quantity: quantity(1000), unitPrice: cents(10_000) })] });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
  });

  it('a second attempt after a failure in the middle goes on with the same number and file', async () => {
    const inv = await draft();
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'permission' });
    const firstFile = must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'));
    repo.saveDocument = save;
    const issued = await issueOk(inv.id, { now: new Date('2026-10-31T10:05:00Z') });
    expect(issued.issued?.number).toBe('RE-2026-0001');
    expect(issued.issued?.pdf.sha256).toBe(await sha256Hex(firstFile.slice()));
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf', 'RE-2026-0001.xml']);
    // the next invoice gets the next number
    expect((await issueOk((await draft()).id)).issued?.number).toBe('RE-2026-0002');
  });

  /** An interrupted attempt: the reservation and the PDF are written, the record is not saved */
  async function interrupted(id: DocumentId, over: Partial<IssueContext> = {}): Promise<void> {
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await issue(id, ctx(over))).toEqual({ ok: false, failure: 'permission' });
    repo.saveDocument = save;
  }

  /** The draft with another content, saved in the folder and in the documents of the context */
  async function edit(inv: InvoiceFile, over: Partial<InvoiceFile>): Promise<void> {
    const edited = { ...inv, ...over };
    must(await repo.saveDocument(edited));
    documents.set(edited.id, edited);
  }

  it('a reservation from an interrupted attempt is not reused when the invoice date moved into another year', async () => {
    const inv = await draft({ date: '2026-12-30' });
    await interrupted(inv.id);
    await edit(inv, { date: '2027-01-05' });
    const issued = await issueOk(inv.id);
    expect(issued.issued).toMatchObject({ number: 'RE-2027-0001', counter: 1, counterKey: '2027', pdf: { file: 'RE-2027-0001.pdf' } });
    // the old reservation stays as a gap; the next invoice of 2026 does not reuse its number
    expect((await issueOk((await draft({ date: '2026-12-31' })).id)).issued?.number).toBe('RE-2026-0002');
  });

  it('stops when the draft was edited after an interrupted attempt: the stale PDF is not recorded, and not overwritten', async () => {
    const inv = await draft();
    await interrupted(inv.id);
    const stale = must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'));
    await edit(inv, { lines: [sampleLine({ unitPrice: cents(1_753_038) })] });
    expect(await issue(inv.id, ctx({ now: new Date('2026-10-31T10:05:00Z') }))).toEqual({ ok: false, failure: 'fileDiffers' });
    // nothing changed: the file as it was, no issued record, no audit entry
    expect(must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'))).toEqual(stale);
    const [onDisk] = must(await new FsRepository(root.asHandle()).loadDocuments()).documents;
    expect(onDisk?.issued).toBeNull();
    await expect(root.getDirectoryHandle('audit')).rejects.toThrow();
    // putting the draft back as it was lets the retry finish with the file of the first attempt
    await edit(inv, { lines: inv.lines });
    const issued = await issueOk(inv.id, { now: new Date('2026-10-31T10:07:00Z') });
    expect(issued.issued?.pdf.sha256).toBe(await sha256Hex(stale.slice()));
  });

  it('stops when the file of the number is not a PDF made from this document', async () => {
    const inv = await draft();
    await interrupted(inv.id);
    must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'));
    const junk = new Uint8Array([1, 2, 3]);
    const handle = await (await root.getDirectoryHandle('documents')).getDirectoryHandle('issued');
    const w = await (await handle.getFileHandle('RE-2026-0001.pdf')).createWritable();
    await w.write(junk);
    await w.close();
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'fileDiffers' });
    expect(must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'))).toEqual(junk);
  });

  it('a reservation is not reused when the month of the number moved', async () => {
    company = sampleCompany({ invoiceDefaults: { ...sampleCompany().invoiceDefaults, numberPattern: 'R{YYYY}{MM}-{NNN}', quotePattern: 'A{NNN}', paymentTermDays: 14, footer: '' } });
    const inv = await draft({ date: '2026-10-30' });
    await interrupted(inv.id);
    await edit(inv, { date: '2026-11-02' });
    expect((await issueOk(inv.id)).issued?.number).toBe('R202611-002');
  });

  it('an issued invoice is returned as it is', async () => {
    const issued = await issueOk((await draft()).id);
    expect(await issue(issued.id, ctx())).toEqual({ ok: true, document: issued, auditWritten: true });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf', 'RE-2026-0001.xml']);
  });

  it('notices when the reservation does not hold after reading it back', async () => {
    const inv = await draft();
    const write = repo.writeNumbering.bind(repo);
    // another device's file wins the race: our reservation is not in what is read back
    repo.writeNumbering = async (file) => write({ ...file, reservations: file.reservations.map((r) => ({ ...r, documentId: 'other' as DocumentId })) });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'conflict' });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
  });
});

describe('issuing on behalf of an organiser (F33)', () => {
  let organiser: ContactFile;
  beforeEach(() => {
    organiser = makeContact(sampleContact({ name: 'Event GmbH', roles: { customer: false, supplier: true }, vatId: 'DE123456789' }));
  });
  const withOrganiser = (over: Partial<IssueContext> = {}) => ctx({ contacts: new Map([[customer.id, customer], [organiser.id, organiser]]), ...over });

  async function organisedDraft(): Promise<InvoiceFile> {
    const inv = makeInvoice(customer.id, company.bank.defaultAccountId, sampleInvoice(), null, organiser.id);
    must(await repo.saveDocument(inv));
    documents.set(inv.id, inv);
    return inv;
  }

  it('keeps the organiser in the snapshot as it was, and the cancellation keeps it too', async () => {
    const inv = await organisedDraft();
    const r = await issue(inv.id, withOrganiser());
    if (!r.ok) throw new Error(r.failure);
    documents.set(r.document.id, r.document);
    expect(r.document.organiserId).toBe(organiser.id);
    expect(r.document.issued?.snapshot.organiser).toMatchObject({ name: 'Event GmbH', vatId: 'DE123456789' });
    // the totals and the customer are those of the invoice: the organiser changes neither
    expect(r.document.issued?.snapshot.customer.name).toBe('Kunde GmbH');
    expect(invoiceTotals(r.document, false)).toEqual(invoiceTotals(inv, false));

    organiser = { ...organiser, name: 'Anders AG', deletedAt: '2026-11-01T00:00:00.000Z' };
    const c = await cancel(r.document.id, withOrganiser({ now: new Date('2026-11-05T09:00:00Z') }));
    if (!c.ok) throw new Error(c.failure);
    expect(c.document.organiserId).toBe(organiser.id);
    expect(c.document.issued?.snapshot.organiser?.name).toBe('Event GmbH');
  });

  it('an invoice without an organiser, and a finalized quote, have none in their snapshot', async () => {
    const issued = await issueOk((await draft()).id);
    expect(issued.issued?.snapshot.organiser).toBeNull();
  });

  it('refuses an invoice whose organiser was deleted or is gone, and writes nothing', async () => {
    const inv = await organisedDraft();
    organiser = { ...organiser, deletedAt: '2026-10-30T00:00:00.000Z' };
    expect(await issue(inv.id, withOrganiser())).toEqual({ ok: false, failure: 'notReady' });
    expect(await issue(inv.id, ctx())).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
  });
});

describe('cancel', () => {
  const later = { now: new Date('2026-11-05T09:00:00Z') };

  /** Cancels and keeps the result in the documents, as the store does */
  async function cancelOk(id: DocumentId, over: Partial<IssueContext> = later): Promise<InvoiceFile> {
    const r = await cancel(id, ctx(over));
    if (!r.ok) throw new Error(`cancel failed: ${r.failure}`);
    documents.set(r.document.id, r.document);
    return r.document;
  }

  it('issues the cancellation with the next number, the opposite amounts, its PDF and an audit entry', async () => {
    const original = await issueOk((await draft()).id);
    const c = await cancelOk(original.id);
    expect(c.id).not.toBe(original.id);
    expect(c.cancels).toEqual({ id: original.id, number: 'RE-2026-0001', date: '2026-10-31' });
    expect(c).toMatchObject({ date: '2026-11-05', service: original.service, customerId: original.customerId, quoteId: null });
    expect(c.issued).toMatchObject({ number: 'RE-2026-0002', counter: 2, counterKey: '2026', pdf: { file: 'RE-2026-0002.pdf' } });
    expect(c.issued?.snapshot).toEqual(original.issued?.snapshot);
    expect(invoiceTotals(c, false).gross).toBe(-invoiceTotals(original, false).gross);

    const bytes = must(await repo.readIssuedFile('invoice', 'RE-2026-0002.pdf'));
    expect(await sha256Hex(bytes.slice())).toBe(c.issued?.pdf.sha256);
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getTitle()).toBe('Stornorechnung – RE-2026-0002 – Kunde GmbH – 05.11.2026');

    // in the folder: the invoice as it was, and its cancellation
    const onDisk = must(await new FsRepository(root.asHandle()).loadDocuments()).documents;
    expect(onDisk.find((d) => d.id === original.id)).toEqual(original);
    expect(onDisk.find((d) => d.id === c.id)).toEqual(c);
    const lines = (await text(await root.getDirectoryHandle('audit'), '2026-11.jsonl')).trim().split('\n');
    const issueLine = (await text(await root.getDirectoryHandle('audit'), '2026-10.jsonl')).trim();
    const totals = invoiceTotals(c, false);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      at: '2026-11-05T09:00:00.000Z',
      action: 'cancel',
      documentId: c.id,
      number: 'RE-2026-0002',
      files: [c.issued?.pdf, c.issued?.xml],
      device: 'device-1',
      cancels: { documentId: original.id, number: 'RE-2026-0001' },
      recordSha256: c.issued?.recordSha256,
      totals: { net: totals.net, vat: totals.tax, gross: totals.gross },
      // chained to the line of the invoice, in the month before
      prev: auditLineHash(issueLine),
    });
    expect(totals.gross).toBeLessThan(0);
    // the next invoice goes on in the same range
    expect((await issueOk((await draft()).id, later)).issued?.number).toBe('RE-2026-0003');
  });

  it('keeps the master data of the invoice, also when the customer and the account changed since', async () => {
    const original = await issueOk((await draft()).id);
    customer = { ...customer, name: 'Neuer Name AG', deletedAt: '2026-11-01T00:00:00.000Z' };
    company = { ...company, bank: { ...company.bank, accounts: company.bank.accounts.map((a) => ({ ...a, deletedAt: '2026-11-01T00:00:00.000Z' })) } };
    const c = await cancelOk(original.id);
    expect(c.issued?.snapshot.customer.name).toBe('Kunde GmbH');
    expect(c.issued?.snapshot.account).toEqual(original.issued?.snapshot.account);
  });

  it('the ID of a cancellation is a UUID that follows from the invoice', async () => {
    const a = await cancellationId('0f8fad5b-d9cb-469f-a165-70867728950e' as DocumentId);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await cancellationId('0f8fad5b-d9cb-469f-a165-70867728950e' as DocumentId)).toBe(a);
    expect(await cancellationId('7c9e6679-7425-40de-944b-e07fc1f90ae7' as DocumentId)).not.toBe(a);
  });

  it('is numbered in the year of the cancellation', async () => {
    const original = await issueOk((await draft({ date: '2026-12-30' })).id);
    const c = await cancelOk(original.id, { now: new Date('2027-01-04T09:00:00Z') });
    expect(c.issued?.number).toBe('RE-2027-0001');
  });

  it('a reservation from an interrupted attempt is not reused when the retry falls into the next year', async () => {
    const original = await issueOk((await draft({ date: '2026-12-01' })).id);
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await cancel(original.id, ctx({ now: new Date('2026-12-31T09:00:00Z') }))).toEqual({ ok: false, failure: 'permission' });
    repo.saveDocument = save;
    const c = await cancelOk(original.id, { now: new Date('2027-01-04T09:00:00Z') });
    expect(c.issued).toMatchObject({ number: 'RE-2027-0001', counterKey: '2027' });
    expect(c.date).toBe('2027-01-04');
  });

  it('an invoice is cancelled once: a second call returns its cancellation', async () => {
    const original = await issueOk((await draft()).id);
    const c = await cancelOk(original.id);
    expect(await cancel(original.id, ctx(later))).toEqual({ ok: true, document: c, auditWritten: true });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf', 'RE-2026-0001.xml', 'RE-2026-0002.pdf', 'RE-2026-0002.xml']);
  });

  it('refuses a draft, a cancellation and an unknown invoice', async () => {
    const d = await draft();
    const c = await cancelOk((await issueOk((await draft()).id)).id);
    for (const id of [d.id, c.id, 'nope' as DocumentId]) expect(await cancel(id, ctx(later))).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf', 'RE-2026-0001.xml', 'RE-2026-0002.pdf', 'RE-2026-0002.xml']);
  });

  it('a second attempt after a failure in the middle goes on with the same number and file', async () => {
    const original = await issueOk((await draft()).id);
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await cancel(original.id, ctx(later))).toEqual({ ok: false, failure: 'permission' });
    repo.saveDocument = save;
    const c = await cancelOk(original.id, { now: new Date('2026-11-05T09:10:00Z') });
    expect(c.issued?.number).toBe('RE-2026-0002');
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf', 'RE-2026-0001.xml', 'RE-2026-0002.pdf', 'RE-2026-0002.xml']);
  });
});

describe('issueQuote', () => {
  /** A saved quote in the folder and in the documents of the context */
  async function quote(over: Parameters<typeof sampleQuote>[0] = {}): Promise<QuoteFile> {
    const q = makeQuote(customer.id, sampleQuote(over));
    must(await repo.saveDocument(q));
    documents.set(q.id, q);
    return q;
  }

  /** Finalizes and keeps the result in the documents, as the store does */
  async function finalizeOk(id: DocumentId, over: Partial<IssueContext> = {}): Promise<QuoteFile> {
    const r = await issueQuote(id, ctx(over));
    if (!r.ok) throw new Error(`issueQuote failed: ${r.failure}`);
    documents.set(r.document.id, r.document);
    return r.document;
  }

  it('gives the first quote number, writes the final PDF to documents/quotes/ with its hash, the range file and the audit entry', async () => {
    const q = await quote();
    const done = await finalizeOk(q.id);
    expect(done.issued).toMatchObject({ number: 'AN-2026-0001', counter: 1, counterKey: '2026', issuedAt: '2026-10-31T10:00:00.000Z', pdf: { file: 'AN-2026-0001.pdf' } });
    expect(done.issued?.snapshot.customer.name).toBe('Kunde GmbH');
    expect(done.issued?.snapshot.organiser).toBeNull();
    // the quote shows the default account in its footer
    expect(done.issued?.snapshot.account).toEqual({ kind: 'bank', name: 'Geschäftskonto', holder: 'Erika Mustermann', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' });
    expect({ ...done, issued: null }).toEqual(q);

    // the PDF is the final quote: its number, without the draft marks
    const bytes = must(await repo.readIssuedFile('quote', 'AN-2026-0001.pdf'));
    expect(await sha256Hex(bytes.slice())).toBe(done.issued?.pdf.sha256);
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getTitle()).toBe('Angebot – AN-2026-0001 – Kunde GmbH – 22.10.2026');

    const [onDisk] = must(await new FsRepository(root.asHandle()).loadDocuments()).documents;
    expect(onDisk).toEqual(done);
    const range = must(await repo.readNumbering('quote'));
    expect(range).toMatchObject({ range: 'quote', counters: [{ key: '2026', last: 1 }] });
    expect(range?.reservations).toEqual([{ number: 'AN-2026-0001', counterKey: '2026', counter: 1, documentId: q.id, device: 'device-1', at: '2026-10-31T10:00:00.000Z' }]);
    // the invoice range is not touched
    expect(must(await repo.readNumbering('invoice'))).toBeNull();
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
    const audit = JSON.parse((await text(await root.getDirectoryHandle('audit'), '2026-10.jsonl')).trim()) as Record<string, unknown>;
    const totals = documentTotals(done.lines, false, done.discount);
    expect(audit).toEqual({
      at: '2026-10-31T10:00:00.000Z',
      action: 'issueQuote',
      documentId: q.id,
      number: 'AN-2026-0001',
      files: [{ file: 'AN-2026-0001.pdf', sha256: done.issued?.pdf.sha256 }],
      device: 'device-1',
      recordSha256: done.issued?.recordSha256,
      totals: { net: totals.net, vat: totals.tax, gross: totals.gross },
      prev: null,
    });
    expect(done.issued?.recordSha256).toBe(recordSha256(JSON.parse(await text(await root.getDirectoryHandle('documents'), `${q.id}.json`))));
  });

  it('quotes are counted apart from invoices, and start again every year by the date of the quote', async () => {
    const inv = await issueOk((await draft()).id);
    const a = await finalizeOk((await quote()).id);
    const b = await finalizeOk((await quote()).id);
    const c = await finalizeOk((await quote({ date: '2027-01-04', validUntil: '2027-02-03' })).id);
    expect([inv.issued?.number, a.issued?.number, b.issued?.number, c.issued?.number]).toEqual(['RE-2026-0001', 'AN-2026-0001', 'AN-2026-0002', 'AN-2027-0001']);
    expect((await issueOk((await draft()).id)).issued?.number).toBe('RE-2026-0002');
  });

  it('refuses a quote without lines, one that has run out, and one whose customer is gone, and writes nothing', async () => {
    const empty = await quote({ lines: [] });
    const expired = await quote({ date: '2026-10-01', validUntil: '2026-10-30' });
    const orphan = await quote();
    for (const [id, over] of [
      [empty.id, {}],
      [expired.id, {}],
      [orphan.id, { contacts: new Map() }],
    ] as const) {
      expect(await issueQuote(id, ctx(over))).toEqual({ ok: false, failure: 'notReady' });
    }
    expect(must(await repo.readNumbering('quote'))).toBeNull();
    expect(must(await repo.listIssuedFiles('quote'))).toEqual([]);
  });

  it('a finalized quote is returned as it is; an invoice is no quote', async () => {
    const done = await finalizeOk((await quote()).id);
    expect(await issueQuote(done.id, ctx())).toEqual({ ok: true, document: done, auditWritten: true });
    expect(await issueQuote((await draft()).id, ctx())).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.listIssuedFiles('quote'))).toEqual(['AN-2026-0001.pdf']);
  });

  it('a second attempt after a failure in the middle goes on with the same number and file', async () => {
    const q = await quote();
    const save = repo.saveDocument.bind(repo);
    repo.saveDocument = async () => err({ kind: 'permission', cause: new Error('denied') });
    expect(await issueQuote(q.id, ctx())).toEqual({ ok: false, failure: 'permission' });
    repo.saveDocument = save;
    const done = await finalizeOk(q.id, { now: new Date('2026-10-31T10:05:00Z') });
    expect(done.issued?.number).toBe('AN-2026-0001');
    expect(must(await repo.listIssuedFiles('quote'))).toEqual(['AN-2026-0001.pdf']);
    expect((await finalizeOk((await quote()).id)).issued?.number).toBe('AN-2026-0002');
  });

  /** A saved new version of a finalized quote, as the form saves it */
  async function version(of: QuoteFile, over: Parameters<typeof sampleQuote>[0] = {}): Promise<QuoteFile> {
    if (!of.issued) throw new Error('only a finalized quote gets a new version');
    const v = makeQuote(customer.id, sampleQuote(over), nextVersionOf({ ...of, issued: of.issued }));
    must(await repo.saveDocument(v));
    documents.set(v.id, v);
    return v;
  }

  it('a new version gets the first number with its version, keeps the counter of the first, and names what it replaces', async () => {
    const first = await finalizeOk((await quote()).id);
    const other = await finalizeOk((await quote()).id);
    const draft2 = await version(first, { subject: 'Website-Relaunch, geändert' });
    expect(draft2.revises).toEqual({ id: first.id, number: 'AN-2026-0001', date: '2026-10-22', firstNumber: 'AN-2026-0001', version: 2 });
    const v2 = await finalizeOk(draft2.id);
    expect(v2.issued).toMatchObject({ number: 'AN-2026-0001-2', counter: 1, counterKey: '2026', pdf: { file: 'AN-2026-0001-2.pdf' } });
    const bytes = must(await repo.readIssuedFile('quote', 'AN-2026-0001-2.pdf'));
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getTitle()).toBe('Angebot – AN-2026-0001-2 – Kunde GmbH – 22.10.2026');

    // the version of a version
    const v3 = await finalizeOk((await version(v2)).id);
    expect(v3.revises).toEqual({ id: v2.id, number: 'AN-2026-0001-2', date: '2026-10-22', firstNumber: 'AN-2026-0001', version: 3 });
    expect(v3.issued?.number).toBe('AN-2026-0001-3');

    // versions do not move the counter back; a new quote goes on after the last one
    expect(other.issued?.number).toBe('AN-2026-0002');
    expect(must(await repo.readNumbering('quote'))?.counters).toEqual([{ key: '2026', last: 2 }]);
    expect((await finalizeOk((await quote()).id)).issued?.number).toBe('AN-2026-0003');
  });

  it('refuses a version when the quote it replaces has another finalized version already', async () => {
    const first = await finalizeOk((await quote()).id);
    const a = await version(first);
    const b = await version(first);
    expect((await finalizeOk(a.id)).issued?.number).toBe('AN-2026-0001-2');
    expect(await issueQuote(b.id, ctx())).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.listIssuedFiles('quote'))).toEqual(['AN-2026-0001.pdf', 'AN-2026-0001-2.pdf']);
  });
});

describe('issuing for a small business after the 100,000 € limit was crossed (§ 19 Abs. 1 UStG)', () => {
  const SMALL_TAX = { taxNumber: '12/345/67890', vatId: '', vat: { kind: 'smallBusiness' as const }, business: { kind: 'freelance' as const } };
  let payments: Map<string, PaymentFile>;

  /** An invoice of 100,000.01 € without VAT, issued earlier and paid on the given day: the limit is crossed that day */
  const crossOn = (day: string) => {
    const big = {
      ...makeInvoice(customer.id, company.bank.defaultAccountId, sampleInvoice({ date: '2026-03-01', lines: [sampleLine({ quantity: quantity(1000), unitPrice: cents(10_000_001), vatRate: basisPoints(0) })] }), null),
      issued: sampleIssued('RE-2026-0001'),
    };
    documents.set(big.id, big);
    const p = makePayment(big.id, { date: day, amount: cents(10_000_001), accountId: company.bank.defaultAccountId, note: '' });
    payments.set(p.id, p);
  };

  beforeEach(() => {
    company = sampleCompany({ tax: SMALL_TAX });
    payments = new Map();
  });

  it('refuses a draft dated after the crossing day, and writes nothing', async () => {
    crossOn('2026-06-02');
    const inv = await draft({ date: '2026-06-03' });
    expect(await issue(inv.id, ctx({ payments }))).toEqual({ ok: false, failure: 'notReady' });
    expect(must(await repo.readNumbering('invoice'))).toBeNull();
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual([]);
  });

  it('issues a draft dated before the crossing, also when it is issued late', async () => {
    crossOn('2026-06-02');
    const inv = await draft({ date: '2026-05-20' });
    const done = await issue(inv.id, ctx({ payments }));
    expect(done.ok).toBe(true);
  });

  it('issues a service not taxable in Germany after the crossing: it shows no VAT either way', async () => {
    crossOn('2026-06-02');
    customer = makeContact(sampleContact({ address: { street: 'Main St 1', postalCode: '10001', city: 'New York', country: 'US' } }));
    const inv = await draft({ date: '2026-06-03', taxTreatment: 'notTaxable' });
    expect((await issue(inv.id, ctx({ payments }))).ok).toBe(true);
  });

  it('does not refuse a company with regular VAT, which charges VAT', async () => {
    company = sampleCompany();
    crossOn('2026-06-02');
    const inv = await draft({ date: '2026-06-03' });
    expect((await issue(inv.id, ctx({ payments }))).ok).toBe(true);
  });

  it('issues without payments, as before', async () => {
    const inv = await draft({ date: '2026-06-03' });
    expect((await issue(inv.id, ctx({ payments }))).ok).toBe(true);
  });
});
