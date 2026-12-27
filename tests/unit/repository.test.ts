import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FsRepository } from '../../src/data/fs/FsRepository';
import { classifyError } from '../../src/data/repository';
import { writeFile } from '../../src/data/fs/jsonFile';
import { MemDir, MemFile } from '../../src/data/fs/memoryFs';
import { must } from '../../src/data/result';
import { makeContact, makeDunning, makeInvoice, makeItem, makePayment, makePayout, makeQuote, nowIso, SCHEMA_VERSION } from '../../src/data/schema';
import { brandId } from '../../src/data/ids';
import { auditLineHash, integrityFindings, recordSha256 } from '../../src/data/integrity';
import type { CompanyFile } from '../../src/data/types';
import { cents } from '../../src/domain/money';
import { sampleCompany, sampleContact, sampleInvoice, sampleIssued, sampleItem, samplePayout, sampleQuote } from './fixtures';

let root: MemDir;
let repo: FsRepository;
let company: CompanyFile;

const text = async (dir: MemDir, name: string) => (await (await dir.getFileHandle(name)).getFile()).text();
/** The lines of backups/<name>.jsonl.gz, unpacked and parsed (#93) */
const backupLines = async (name: string): Promise<{ kind: string; schemaVersion?: number; record?: unknown }[]> => {
  const file = await (await (await root.getDirectoryHandle('backups')).getFileHandle(`${name}.jsonl.gz`)).getFile();
  const unpacked = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return unpacked
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
};
const noRecords = { contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] };
const edit = (c: CompanyFile, patch: Partial<CompanyFile>, fields: (keyof CompanyFile['fieldUpdatedAt'])[]): CompanyFile => {
  const at = nowIso();
  return { ...c, ...patch, fieldUpdatedAt: { ...c.fieldUpdatedAt, ...Object.fromEntries(fields.map((f) => [f, at])) } };
};

beforeEach(async () => {
  root = new MemDir('Muster Design');
  repo = new FsRepository(root.asHandle());
  company = sampleCompany();
  must(await repo.createCompany(company, []));
});

describe('FsRepository', () => {
  it('creates and reads a company', async () => {
    expect(root.children.has('company.json')).toBe(true);
    expect(JSON.parse(await text(root, 'company.json')).schemaVersion).toBe(SCHEMA_VERSION);
    expect(must(await new FsRepository(root.asHandle()).readCompany())).toEqual(company);
    expect(must(await repo.hasCompany())).toBe(true);
    expect(must(await repo.isEmpty())).toBe(false);
  });

  it('an empty folder has no company', async () => {
    const empty = new FsRepository(new MemDir('x').asHandle());
    expect(must(await empty.hasCompany())).toBe(false);
    expect(must(await empty.isEmpty())).toBe(true);
    expect((await empty.readCompany()).ok).toBe(false);
  });

  it('does not create a second company in the same folder', async () => {
    const r = await repo.createCompany(sampleCompany(), []);
    expect(r.ok || r.error.kind).toBe('invalid');
  });

  it('writes assets first and company.json last', async () => {
    const dir = new MemDir('new');
    const order: string[] = [];
    const getFile = dir.getFileHandle.bind(dir);
    const getDir = dir.getDirectoryHandle.bind(dir);
    dir.getFileHandle = async (name, opts) => (opts?.create && order.push(name), getFile(name, opts));
    dir.getDirectoryHandle = async (name, opts) => (opts?.create && order.push(`${name}/`), getDir(name, opts));
    must(await new FsRepository(dir.asHandle()).createCompany(company, [{ name: 'logo-0123456789abcdef.png', data: new Blob(['png']) }]));
    expect(order).toEqual(['assets/', 'company.json']);
  });

  it('merges a change made by another device field by field', async () => {
    const other = new FsRepository(root.asHandle());
    const theirs = must(await other.readCompany());
    must(await other.saveCompany(edit(theirs, { name: 'Changed elsewhere' }, ['name'])));
    // this device still has the old state and changes another field
    const accounts = company.bank.accounts.map((a) => (a.kind === 'bank' ? { ...a, bic: 'DEUTDEFF' } : a));
    const mine = edit(company, { bank: { ...company.bank, accounts } }, ['bank']);
    const written = must(await repo.saveCompany(mine));
    expect(written.name).toBe('Changed elsewhere');
    expect(written.bank).toEqual(mine.bank);
    expect(must(await other.readCompany())).toEqual(written);
  });

  it('the later edit of a field wins, whichever device writes first', async () => {
    const mine = edit(company, { name: 'Mine, later' }, ['name']);
    await new Promise((r) => setTimeout(r, 2));
    const other = new FsRepository(root.asHandle());
    must(await other.readCompany());
    must(await other.saveCompany(edit(company, { name: 'Theirs, earlier' }, ['name'])));
    // "theirs" has the later stamp (it was made after "mine"), so it wins
    expect(must(await repo.saveCompany(mine)).name).toBe('Theirs, earlier');
  });

  it('returns the same object when nothing had to be merged', async () => {
    const mine = edit(company, { owner: 'E. Mustermann' }, ['owner']);
    expect(must(await repo.saveCompany(mine))).toBe(mine);
  });

  it('never overwrites company.json of another company or a newer version', async () => {
    const other = sampleCompany({ name: 'Another' });
    const file = (await root.getFileHandle('company.json')) as MemFile;
    file.content = new Blob([JSON.stringify(other)]);
    file.lastModified += 10;
    const r = await repo.saveCompany(edit(company, { name: 'x' }, ['name']));
    expect(r.ok).toBe(false);
    expect(JSON.parse(await text(root, 'company.json')).name).toBe('Another');

    file.content = new Blob([JSON.stringify({ ...company, schemaVersion: SCHEMA_VERSION + 1 })]);
    file.lastModified += 10;
    const newer = await repo.saveCompany(company);
    expect(!newer.ok && newer.error.kind).toBe('newerSchema');
  });

  it('keeps an existing asset and refuses unsafe names', async () => {
    must(await repo.writeAsset({ name: 'logo-0123456789abcdef.png', data: new Blob(['first']) }));
    must(await repo.writeAsset({ name: 'logo-0123456789abcdef.png', data: new Blob(['second']) }));
    expect(await must(await repo.readAsset('logo-0123456789abcdef.png')).text()).toBe('first');
    for (const name of ['../company.json', 'a/b', '..', '']) {
      expect((await repo.writeAsset({ name, data: new Blob(['x']) })).ok).toBe(false);
      const read = await repo.readAsset(name);
      expect(!read.ok && read.error.kind).toBe('invalid');
    }
  });

  it('writes, lists and removes backups', async () => {
    must(await repo.writeBackup('2026-10-20', { company, contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] }));
    must(await repo.writeBackup('2026-10-21', { company, contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] }));
    expect(must(await repo.listBackups()).map((b) => b.name)).toEqual(['2026-10-21', '2026-10-20']);
    const [header, first] = await backupLines('2026-10-21');
    expect(header).toMatchObject({ kind: 'backup', schemaVersion: SCHEMA_VERSION });
    expect(first).toMatchObject({ kind: 'company', record: { id: company.id } });
    expect((await repo.removeBackup('../company.json')).ok).toBe(false);
    must(await repo.removeBackup('2026-10-20.jsonl.gz'));
    expect(must(await repo.listBackups()).map((b) => b.name)).toEqual(['2026-10-21']);
    expect((await repo.writeBackup('../x', { company, contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] })).ok).toBe(false);
  });
});

describe('contacts in the folder', () => {
  const contactsDir = async () => root.getDirectoryHandle('contacts', { create: true });

  it('saves and loads contacts, deleted ones included', async () => {
    const a = makeContact(sampleContact({ name: 'A' }));
    const b = { ...makeContact(sampleContact({ name: 'B', customerNumber: '' })), deletedAt: nowIso() };
    must(await repo.saveContact(a));
    must(await repo.saveContact(b));
    const { contacts, issues } = must(await new FsRepository(root.asHandle()).loadContacts());
    expect(issues).toEqual([]);
    expect(contacts.map((c) => c.name).sort()).toEqual(['A', 'B']);
    expect(JSON.parse(await text(await contactsDir(), `${a.id}.json`)).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('a broken file is reported, the others still load; conflict copies are not read', async () => {
    const ok1 = makeContact(sampleContact());
    must(await repo.saveContact(ok1));
    const dir = await contactsDir();
    const broken = makeContact(sampleContact());
    ((await dir.getFileHandle(`${broken.id}.json`, { create: true })) as MemFile).content = new Blob(['{ "id": 1 }']);
    const renamed = makeContact(sampleContact());
    ((await dir.getFileHandle('0f8fad5b-d9cb-469f-a165-70867728950e.json', { create: true })) as MemFile).content = new Blob([JSON.stringify(renamed)]);
    ((await dir.getFileHandle(`${ok1.id}-LAPTOP.json`, { create: true })) as MemFile).content = new Blob([JSON.stringify(ok1)]);
    const { contacts, issues } = must(await new FsRepository(root.asHandle()).loadContacts());
    expect(contacts.map((c) => c.id)).toEqual([ok1.id]);
    expect(issues.map((i) => i.file).sort()).toEqual([`contacts/${broken.id}.json`, 'contacts/0f8fad5b-d9cb-469f-a165-70867728950e.json'].sort());
  });

  it('merges a contact changed on another device, and a deletion survives a later edit elsewhere', async () => {
    const c = makeContact(sampleContact());
    must(await repo.saveContact(c));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadContacts()).contacts;
    must(await other.saveContact({ ...theirs!, deletedAt: nowIso(), fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, deletedAt: nowIso() } }));
    const mine = { ...c, notes: 'later note', fieldUpdatedAt: { ...c.fieldUpdatedAt, notes: nowIso() } };
    const written = must(await repo.saveContact(mine));
    expect(written.notes).toBe('later note');
    expect(written.deletedAt).not.toBeNull();
  });
});

describe('reading many records (#87)', () => {
  /** Makes every getFile() of the directory take a moment and counts how many are in flight at once */
  async function slowReads(dir: MemDir) {
    const stats = { inFlight: 0, peak: 0, total: 0 };
    for (const child of dir.children.values()) {
      const file = child as MemFile;
      const original = file.getFile.bind(file);
      file.getFile = async () => {
        stats.total++;
        stats.peak = Math.max(stats.peak, ++stats.inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        stats.inFlight--;
        return original();
      };
    }
    return stats;
  }

  it('reads the files with several reads in flight, but never more than 32', async () => {
    for (let i = 0; i < 100; i++) must(await repo.saveContact(makeContact(sampleContact({ name: `C${i}`, customerNumber: `K-${i}` }))));
    const stats = await slowReads(await root.getDirectoryHandle('contacts'));
    const { contacts, issues } = must(await new FsRepository(root.asHandle()).loadContacts());
    expect(contacts).toHaveLength(100);
    expect(issues).toEqual([]);
    expect(stats.total).toBe(100);
    expect(stats.peak).toBeGreaterThan(1);
    expect(stats.peak).toBeLessThanOrEqual(32);
  });

  it('returns the records and the problems in the order of the file names, whatever read finishes first', async () => {
    for (let i = 0; i < 40; i++) must(await repo.saveContact(makeContact(sampleContact({ name: `C${i}`, customerNumber: `K-${i}` }))));
    const dir = await root.getDirectoryHandle('contacts');
    const ids = [...dir.children.keys()].map((n) => n.replace('.json', '')).sort();
    // two broken files, named so that they sort at both ends
    ((await dir.getFileHandle('00000000-0000-4000-8000-000000000000.json', { create: true })) as MemFile).content = new Blob(['{']);
    ((await dir.getFileHandle('ffffffff-ffff-4fff-8fff-ffffffffffff.json', { create: true })) as MemFile).content = new Blob(['{']);
    // earlier files take longer, so the reads finish in the reverse order
    let delay = 40;
    for (const child of dir.children.values()) {
      const file = child as MemFile;
      const original = file.getFile.bind(file);
      const wait = delay--;
      file.getFile = async () => {
        await new Promise((resolve) => setTimeout(resolve, wait));
        return original();
      };
    }
    const { contacts, issues } = must(await new FsRepository(root.asHandle()).loadContacts());
    expect(contacts.map((c) => c.id)).toEqual(ids);
    expect(issues.map((i) => i.file)).toEqual(['contacts/00000000-0000-4000-8000-000000000000.json', 'contacts/ffffffff-ffff-4fff-8fff-ffffffffffff.json']);
  });

  it('reports the files read and the files listed while the collections load, broken files included', async () => {
    for (let i = 0; i < 30; i++) must(await repo.saveContact(makeContact(sampleContact({ name: `C${i}`, customerNumber: `K-${i}` }))));
    for (let i = 0; i < 20; i++) must(await repo.saveItem(makeItem(sampleItem({ name: `I${i}`, number: `A-${i}` }))));
    const contacts = await root.getDirectoryHandle('contacts');
    ((await contacts.getFileHandle('00000000-0000-4000-8000-000000000000.json', { create: true })) as MemFile).content = new Blob(['{']);
    const reader = new FsRepository(root.asHandle());
    const seen: { read: number; total: number }[] = [];
    const stop = reader.watchReads((read, total) => seen.push({ read, total }));
    await Promise.all([reader.loadContacts(), reader.loadItems()]);
    stop();
    expect(seen.at(-1)).toEqual({ read: 51, total: 51 });
    for (const [i, p] of seen.entries()) {
      expect(p.read).toBeLessThanOrEqual(p.total);
      if (i > 0) expect(p.read).toBeGreaterThanOrEqual(seen[i - 1]!.read);
    }
    // once stopped, a later load reports nothing
    const before = seen.length;
    await reader.loadContacts();
    expect(seen).toHaveLength(before);
  });
});

describe('items in the folder', () => {
  it('saves and loads items, deleted ones included', async () => {
    const a = makeItem(sampleItem({ name: 'A' }));
    const b = { ...makeItem(sampleItem({ name: 'B', number: '' })), deletedAt: nowIso() };
    must(await repo.saveItem(a));
    must(await repo.saveItem(b));
    const { items, issues } = must(await new FsRepository(root.asHandle()).loadItems());
    expect(issues).toEqual([]);
    expect(items.map((i) => i.name).sort()).toEqual(['A', 'B']);
    const dir = await root.getDirectoryHandle('items');
    expect(JSON.parse(await text(dir, `${a.id}.json`))).toMatchObject({ schemaVersion: SCHEMA_VERSION, netPrice: 8500, unit: 'HUR' });
  });

  it('a broken file is reported, the others still load', async () => {
    const good = makeItem(sampleItem());
    must(await repo.saveItem(good));
    const dir = await root.getDirectoryHandle('items');
    const broken = makeItem(sampleItem());
    ((await dir.getFileHandle(`${broken.id}.json`, { create: true })) as MemFile).content = new Blob([JSON.stringify({ ...broken, netPrice: 85.5 })]);
    const { items, issues } = must(await new FsRepository(root.asHandle()).loadItems());
    expect(items.map((i) => i.id)).toEqual([good.id]);
    expect(issues.map((i) => i.file)).toEqual([`items/${broken.id}.json`]);
  });

  it('merges an item changed on another device field by field', async () => {
    const item = makeItem(sampleItem());
    must(await repo.saveItem(item));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadItems()).items;
    must(await other.saveItem({ ...theirs!, netPrice: cents(9500), fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, netPrice: nowIso() } }));
    const mine = { ...item, name: 'Webdesign und Pflege', fieldUpdatedAt: { ...item.fieldUpdatedAt, name: nowIso() } };
    const written = must(await repo.saveItem(mine));
    expect(written).toMatchObject({ name: 'Webdesign und Pflege', netPrice: 9500 });
  });
});

describe('documents in the folder', () => {
  const customer = brandId<'ContactId'>('0f8fad5b-d9cb-469f-a165-70867728950e');

  it('saves and loads quotes, deleted ones included', async () => {
    const a = makeQuote(customer, sampleQuote());
    const b = { ...makeQuote(customer, sampleQuote({ subject: 'B', lines: [] })), deletedAt: nowIso() };
    must(await repo.saveDocument(a));
    must(await repo.saveDocument(b));
    const { documents, issues } = must(await new FsRepository(root.asHandle()).loadDocuments());
    expect(issues).toEqual([]);
    expect(documents.map((d) => d.subject).sort()).toEqual(['B', 'Website-Relaunch']);
    const dir = await root.getDirectoryHandle('documents');
    expect(JSON.parse(await text(dir, `${a.id}.json`))).toMatchObject({ schemaVersion: SCHEMA_VERSION, kind: 'quote', customerId: customer });
  });

  it('merges a quote changed on another device field by field; the lines change as a whole', async () => {
    const quote = makeQuote(customer, sampleQuote());
    must(await repo.saveDocument(quote));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadDocuments()).documents;
    must(await other.saveDocument({ ...theirs!, lines: theirs!.lines.slice(0, 1), fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, lines: nowIso() } }));
    const mine = { ...quote, subject: 'Neu', fieldUpdatedAt: { ...quote.fieldUpdatedAt, subject: nowIso() } };
    const written = must(await repo.saveDocument(mine));
    expect(written.subject).toBe('Neu');
    expect(written.lines).toHaveLength(1);
  });

  it('saves and loads invoices next to quotes', async () => {
    const quote = makeQuote(customer, sampleQuote());
    const invoice = makeInvoice(customer, company.bank.defaultAccountId, sampleInvoice(), quote.id);
    must(await repo.saveDocument(quote));
    must(await repo.saveDocument(invoice));
    const { documents, issues } = must(await new FsRepository(root.asHandle()).loadDocuments());
    expect(issues).toEqual([]);
    expect(documents.map((d) => d.kind).sort()).toEqual(['invoice', 'quote']);
    expect(documents.find((d) => d.kind === 'invoice')).toEqual(invoice);
    const dir = await root.getDirectoryHandle('documents');
    expect(JSON.parse(await text(dir, `${invoice.id}.json`))).toMatchObject({ schemaVersion: SCHEMA_VERSION, kind: 'invoice', quoteId: quote.id, service: sampleInvoice().service });
  });

  it('merges an invoice changed on another device field by field', async () => {
    const invoice = makeInvoice(customer, company.bank.defaultAccountId, sampleInvoice(), null);
    must(await repo.saveDocument(invoice));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadDocuments()).documents;
    must(await other.saveDocument({ ...theirs!, paymentTermDays: 30, fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, paymentTermDays: nowIso() } } as typeof invoice));
    const service = { kind: 'date', date: '2026-10-15' } as const;
    const written = must(await repo.saveDocument({ ...invoice, service, fieldUpdatedAt: { ...invoice.fieldUpdatedAt, service: nowIso() } }));
    expect(written).toMatchObject({ kind: 'invoice', service, paymentTermDays: 30 });
  });

  it('never merges a quote with an invoice of the same ID: the save stops and the file stays', async () => {
    const invoice = makeInvoice(customer, company.bank.defaultAccountId, sampleInvoice(), null);
    must(await repo.saveDocument(invoice));
    const dir = await root.getDirectoryHandle('documents');
    const before = await text(dir, `${invoice.id}.json`);
    const quote = { ...makeQuote(customer, sampleQuote()), id: invoice.id };
    const r = await new FsRepository(root.asHandle()).saveDocument(quote);
    expect(!r.ok && r.error.kind).toBe('invalid');
    expect(await text(dir, `${invoice.id}.json`)).toBe(before);
  });
});

describe('issued invoices in the folder', () => {
  const customer = brandId<'ContactId'>('0f8fad5b-d9cb-469f-a165-70867728950e');
  const draft = () => makeInvoice(customer, company.bank.defaultAccountId, sampleInvoice(), null);

  it('a draft saved on another device never overwrites the issued invoice: it gets the issued one back', async () => {
    const inv = draft();
    must(await repo.saveDocument(inv));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadDocuments()).documents;
    const issued = { ...inv, issued: sampleIssued() };
    must(await repo.saveDocument(issued));
    const dir = await root.getDirectoryHandle('documents');
    const before = await text(dir, `${inv.id}.json`);
    const edited = { ...theirs!, subject: 'Geändert', fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, subject: nowIso() } } as typeof inv;
    const written = must(await other.saveDocument(edited));
    expect(written).toMatchObject({ subject: 'Website-Relaunch', issued: { number: 'RE-2026-0001' } });
    expect(await text(dir, `${inv.id}.json`)).toBe(before);
  });

  it('a file replaced by another device with an older modification time is still noticed and merged', async () => {
    const inv = draft();
    must(await repo.saveDocument(inv));
    const dir = await root.getDirectoryHandle('documents');
    // another device (clock behind ours, or a sync client keeping the source time) issues the invoice: older mtime
    const file = (await dir.getFileHandle(`${inv.id}.json`)) as MemFile;
    const mtime = file.lastModified;
    file.content = new Blob([JSON.stringify({ ...inv, schemaVersion: SCHEMA_VERSION, issued: sampleIssued() })]);
    file.lastModified = mtime - 5000;
    const edited = { ...inv, subject: 'Geändert', fieldUpdatedAt: { ...inv.fieldUpdatedAt, subject: nowIso() } } as typeof inv;
    const written = must(await repo.saveDocument(edited));
    expect(written).toMatchObject({ issued: { number: 'RE-2026-0001' } });
    expect(JSON.parse(await text(dir, `${inv.id}.json`))).toMatchObject({ issued: { number: 'RE-2026-0001' } });
  });

  it('a file replaced with the same modification time but another size is noticed too', async () => {
    const inv = draft();
    must(await repo.saveDocument(inv));
    const dir = await root.getDirectoryHandle('documents');
    const file = (await dir.getFileHandle(`${inv.id}.json`)) as MemFile;
    const mtime = file.lastModified;
    file.content = new Blob([JSON.stringify({ ...inv, schemaVersion: SCHEMA_VERSION, issued: sampleIssued() })]);
    file.lastModified = mtime;
    const written = must(await repo.saveDocument({ ...inv, subject: 'Geändert', fieldUpdatedAt: { ...inv.fieldUpdatedAt, subject: nowIso() } } as typeof inv));
    expect(written).toMatchObject({ issued: { number: 'RE-2026-0001' } });
  });

  it('an invoice issued with another number elsewhere stops the save', async () => {
    const inv = draft();
    must(await repo.saveDocument({ ...inv, issued: sampleIssued('RE-2026-0001') }));
    const r = await new FsRepository(root.asHandle()).saveDocument({ ...inv, issued: sampleIssued('RE-2026-0002') });
    expect(!r.ok && r.error.kind).toBe('conflict');
  });

  it('an issued invoice in the folder is never written again, not with itself and not with a changed copy (ADR 0009)', async () => {
    const inv = draft();
    must(await repo.saveDocument(inv));
    const issued = { ...inv, issued: sampleIssued() };
    must(await repo.saveDocument(issued));
    const dir = await root.getDirectoryHandle('documents');
    const file = (await dir.getFileHandle(`${inv.id}.json`)) as MemFile;
    const before = { content: await text(dir, `${inv.id}.json`), at: file.lastModified };
    // this repository wrote the file last, so it would not even look at it before writing
    expect(must(await repo.saveDocument(issued))).toBe(issued);
    expect(must(await repo.saveDocument({ ...issued, subject: 'Geändert' }))).toMatchObject({ subject: 'Website-Relaunch' });
    expect(await text(dir, `${inv.id}.json`)).toBe(before.content);
    expect(file.lastModified).toBe(before.at);
  });

  it('loading reports an issued document whose file changed since it was issued, and loads it anyway (#71)', async () => {
    const inv = draft();
    const record = { ...inv, issued: sampleIssued() };
    const issued = { ...record, issued: { ...record.issued, recordSha256: recordSha256({ ...record, schemaVersion: SCHEMA_VERSION }) } };
    must(await repo.saveDocument(issued));
    // issued before the record had a hash: nothing to check
    const legacy = { ...draft(), issued: sampleIssued('RE-2026-0002') };
    must(await repo.saveDocument(legacy));
    const dir = await root.getDirectoryHandle('documents');
    const file = (await dir.getFileHandle(`${inv.id}.json`)) as MemFile;
    // a sync client writes the same record in another layout: not a change
    file.content = new Blob([JSON.stringify(JSON.parse(await text(dir, `${inv.id}.json`)))]);
    expect(must(await new FsRepository(root.asHandle()).loadDocuments()).changed).toEqual([]);
    // the price of a line is changed in the file
    const raw = JSON.parse(await text(dir, `${inv.id}.json`)) as { lines: { unitPrice: number }[] };
    raw.lines[0]!.unitPrice += 100;
    file.content = new Blob([JSON.stringify(raw)]);
    const loaded = must(await new FsRepository(root.asHandle()).loadDocuments());
    expect(loaded.changed).toEqual([inv.id]);
    expect(loaded.documents.map((d) => d.id).sort()).toEqual([inv.id, legacy.id].sort());
  });

  it('an issued file is written once and never replaced', async () => {
    must(await repo.writeIssuedFile('invoice', 'RE-2026-0001.pdf', new Uint8Array([37, 80, 68, 70])));
    const again = await repo.writeIssuedFile('invoice', 'RE-2026-0001.pdf', new Uint8Array([1, 2, 3]));
    expect(!again.ok && again.error.kind).toBe('conflict');
    expect([...must(await repo.readIssuedFile('invoice', 'RE-2026-0001.pdf'))]).toEqual([37, 80, 68, 70]);
    expect(must(await repo.listIssuedFiles('invoice'))).toEqual(['RE-2026-0001.pdf']);
    expect((await repo.writeIssuedFile('invoice', '../company.json', new Uint8Array([1]))).ok).toBe(false);
    expect((await repo.readIssuedFile('invoice', '../company.json')).ok).toBe(false);
  });

  it('listing the issued files reads only the names, not the files (#88)', async () => {
    must(await repo.writeIssuedFile('invoice', 'RE-2026-0001.pdf', new Uint8Array([37, 80, 68, 70])));
    must(await repo.writeIssuedFile('invoice', 'RE-2026-0002.pdf', new Uint8Array([37, 80, 68, 70])));
    const issued = await (await root.getDirectoryHandle('documents')).getDirectoryHandle('issued');
    await writeFile(issued.asHandle(), '.DS_Store', 'x');
    await writeFile(issued.asHandle(), 'RE-2026-0003.pdf.crswap', 'x');
    const getFile = vi.spyOn(MemFile.prototype, 'getFile');
    try {
      expect(must(await repo.listIssuedFiles('invoice')).sort()).toEqual(['RE-2026-0001.pdf', 'RE-2026-0002.pdf']);
      expect(getFile).not.toHaveBeenCalled();
    } finally {
      getFile.mockRestore();
    }
  });

  it('the PDFs of finalized quotes are kept in documents/quotes/, apart from the invoices', async () => {
    must(await repo.writeIssuedFile('quote', 'AN-2026-0001.pdf', new Uint8Array([37, 80, 68, 70])));
    // the same name in the other range is another file: the numbers of the two ranges never block each other
    must(await repo.writeIssuedFile('invoice', 'AN-2026-0001.pdf', new Uint8Array([1])));
    const documents = await root.getDirectoryHandle('documents');
    expect([...must(await repo.readIssuedFile('quote', 'AN-2026-0001.pdf'))]).toEqual([37, 80, 68, 70]);
    expect(await text(await documents.getDirectoryHandle('quotes'), 'AN-2026-0001.pdf')).toBe('%PDF');
    expect(must(await repo.listIssuedFiles('quote'))).toEqual(['AN-2026-0001.pdf']);
    const again = await repo.writeIssuedFile('quote', 'AN-2026-0001.pdf', new Uint8Array([1, 2, 3]));
    expect(!again.ok && again.error.kind).toBe('conflict');
    expect((await repo.writeIssuedFile('quote', '../company.json', new Uint8Array([1]))).ok).toBe(false);
  });

  it('a draft of a quote saved on another device never overwrites the finalized quote', async () => {
    const quote = makeQuote(customer, sampleQuote());
    must(await repo.saveDocument(quote));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadDocuments()).documents;
    must(await repo.saveDocument({ ...quote, issued: sampleIssued('AN-2026-0001') }));
    const dir = await root.getDirectoryHandle('documents');
    const before = await text(dir, `${quote.id}.json`);
    const edited = { ...theirs!, subject: 'Geändert', fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, subject: nowIso() } } as typeof quote;
    const written = must(await other.saveDocument(edited));
    expect(written).toMatchObject({ subject: 'Website-Relaunch', issued: { number: 'AN-2026-0001' } });
    expect(await text(dir, `${quote.id}.json`)).toBe(before);
    // finalized with another number elsewhere: the save stops
    const r = await new FsRepository(root.asHandle()).saveDocument({ ...quote, issued: sampleIssued('AN-2026-0002') });
    expect(!r.ok && r.error.kind).toBe('conflict');
  });

  it('the range file is read back after it is written', async () => {
    expect(must(await repo.readNumbering('invoice'))).toBeNull();
    const file = {
      schemaVersion: SCHEMA_VERSION,
      range: 'invoice' as const,
      counters: [{ key: '2026', last: 1 }],
      reservations: [{ number: 'RE-2026-0001', counterKey: '2026', counter: 1, documentId: brandId<'DocumentId'>('d1'), device: 'dev-1', at: nowIso() }],
    };
    expect(must(await repo.writeNumbering(file))).toEqual(file);
    expect(must(await new FsRepository(root.asHandle()).readNumbering('invoice'))).toEqual(file);
  });

  it('audit entries are appended as JSON lines', async () => {
    const entry = { at: nowIso(), action: 'issue' as const, documentId: brandId<'DocumentId'>('d1'), number: 'RE-2026-0001', files: [{ file: 'RE-2026-0001.pdf', sha256: 'a'.repeat(64) }], device: 'dev-1' };
    must(await repo.appendAudit('2026-10', entry));
    must(await repo.appendAudit('2026-10', { ...entry, number: 'RE-2026-0002' }));
    const lines = (await text(await root.getDirectoryHandle('audit'), '2026-10.jsonl')).trimEnd().split('\n');
    expect(lines.map((l) => (JSON.parse(l) as { number: string }).number)).toEqual(['RE-2026-0001', 'RE-2026-0002']);
    expect((await repo.appendAudit('../x', entry)).ok).toBe(false);
  });
});

describe('the audit log (#73)', () => {
  const entry = (n: number) => ({
    at: `2026-10-0${n}T10:00:00.000Z`,
    action: 'recordPayment' as const,
    documentId: brandId<'DocumentId'>('d1'),
    number: 'RE-2026-0001',
    files: [],
    device: 'dev-1',
    payment: { id: brandId<'PaymentId'>(`p${n}`), date: '2026-10-01', amount: cents(100 * n) },
  });
  const lines = async (month: string) => (await text(await root.getDirectoryHandle('audit'), `${month}.jsonl`)).trimEnd().split('\n');
  const check = async () => integrityFindings({ documents: [], changed: [], unreadable: [], issuedFiles: { invoice: [], quote: [] }, reservations: { invoice: [], quote: [] }, audit: must(await repo.readAuditLog()), fileSha256: null });

  it('chains every line to the line before it, across the month files', async () => {
    must(await repo.appendAudit('2026-10', entry(1)));
    must(await repo.appendAudit('2026-10', entry(2)));
    // an empty month file in between (another program) is skipped
    await writeFile((await root.getDirectoryHandle('audit')).asHandle(), '2026-11.jsonl', '\n');
    must(await repo.appendAudit('2026-12', entry(3)));
    const october = await lines('2026-10');
    const [december] = await lines('2026-12');
    expect(JSON.parse(october[0]!)).toEqual({ ...entry(1), prev: null });
    expect((JSON.parse(october[1]!) as { prev: string }).prev).toBe(auditLineHash(october[0]!));
    expect((JSON.parse(december!) as { prev: string }).prev).toBe(auditLineHash(october[1]!));
    expect(must(await repo.readAuditLog()).months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(await check()).toEqual([]);
  });

  it('appends that overlap lose no line', async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => repo.appendAudit('2026-10', entry(n))));
    expect(results.every((r) => r.ok)).toBe(true);
    expect((await lines('2026-10')).map((l) => (JSON.parse(l) as { payment: { id: string } }).payment.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(await check()).toEqual([]);
  });

  it('a damaged line is kept as it is, the next line chains to it, and the check reports it', async () => {
    await writeFile((await root.getDirectoryHandle('audit', { create: true })).asHandle(), '2026-10.jsonl', '{"at":"2026-10-01T1');
    must(await repo.appendAudit('2026-10', entry(2)));
    const [damaged, next] = await lines('2026-10');
    expect(damaged).toBe('{"at":"2026-10-01T1');
    expect((JSON.parse(next!) as { prev: string }).prev).toBe(auditLineHash(damaged!));
    expect(await check()).toEqual([{ kind: 'auditLineUnreadable', file: 'audit/2026-10.jsonl', line: 1 }]);
  });

  it('names the other files in audit/, without the helper files of the system and of sync clients', async () => {
    must(await repo.appendAudit('2026-10', entry(1)));
    const dir = (await root.getDirectoryHandle('audit')).asHandle();
    await writeFile(dir, '2026-10 (Konflikt).jsonl', 'x');
    await writeFile(dir, '.DS_Store', 'x');
    const log = must(await repo.readAuditLog());
    expect(log.others).toEqual(['2026-10 (Konflikt).jsonl']);
    expect(log.months.map((m) => m.month)).toEqual(['2026-10']);
  });
});

describe('payments in the folder', () => {
  const paymentsDir = async () => root.getDirectoryHandle('payments', { create: true });
  const invoiceId = brandId<'DocumentId'>('1b4e28ba-2fa1-41d2-883f-0016d3cca427');
  const payment = (amount = 5_000) => makePayment(invoiceId, { date: '2026-10-31', amount: cents(amount), accountId: company.bank.defaultAccountId, note: 'Ref 1' });

  it('saves and loads payments, deleted ones included, in payments/', async () => {
    const a = payment();
    const b = payment(6_000);
    must(await repo.savePayment(a));
    const at = nowIso();
    must(await repo.savePayment({ ...b, deletedAt: at, fieldUpdatedAt: { ...b.fieldUpdatedAt, deletedAt: at } }));
    const { payments, issues } = must(await new FsRepository(root.asHandle()).loadPayments());
    expect(issues).toEqual([]);
    expect(payments.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(payments.find((p) => p.id === a.id)).toEqual(a);
    expect(JSON.parse(await text(await paymentsDir(), `${a.id}.json`)).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('a broken payment is reported, the others still load', async () => {
    const good = payment();
    must(await repo.savePayment(good));
    const broken = payment();
    ((await (await paymentsDir()).getFileHandle(`${broken.id}.json`, { create: true })) as MemFile).content = new Blob(['{ "id": 1 }']);
    const { payments, issues } = must(await new FsRepository(root.asHandle()).loadPayments());
    expect(payments.map((p) => p.id)).toEqual([good.id]);
    expect(issues.map((i) => i.file)).toEqual([`payments/${broken.id}.json`]);
  });

  it('a deletion made on another device survives a later save of the older state here', async () => {
    const p = payment();
    must(await repo.savePayment(p));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadPayments()).payments;
    const at = nowIso();
    must(await other.savePayment({ ...theirs!, deletedAt: at, fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, deletedAt: at } }));
    // this device still has the payment as it was and saves it again
    const written = must(await repo.savePayment(p));
    expect(written.deletedAt).toBe(at);
    expect(must(await new FsRepository(root.asHandle()).loadPayments()).payments[0]?.deletedAt).toBe(at);
  });

  it('the daily backup holds the payments as well', async () => {
    const p = payment();
    must(await repo.writeBackup('2026-10-31', { company, ...noRecords, payments: [p] }));
    expect((await backupLines('2026-10-31')).filter((l) => l.kind === 'payment').map((l) => l.record)).toEqual([JSON.parse(JSON.stringify(p))]);
  });
});

describe('dunnings in the folder', () => {
  const invoiceId = brandId<'DocumentId'>('1b4e28ba-2fa1-41d2-883f-0016d3cca427');
  const dunning = (level: 'reminder' | 'level1' = 'reminder') =>
    makeDunning(invoiceId, { level, date: '2026-10-20', debtor: 'business', open: cents(100_000), interestFrom: '2026-10-16', interest: cents(144), flatFee: cents(4_000), fee: cents(0), payBy: '2026-11-03' });

  it('saves and loads dunnings in dunnings/, and a broken one is reported', async () => {
    const a = dunning();
    must(await repo.saveDunning(a));
    const broken = dunning('level1');
    ((await (await root.getDirectoryHandle('dunnings', { create: true })).getFileHandle(`${broken.id}.json`, { create: true })) as MemFile).content = new Blob(['{ "id": 1 }']);
    const { dunnings, issues } = must(await new FsRepository(root.asHandle()).loadDunnings());
    expect(dunnings).toEqual([a]);
    expect(issues.map((i) => i.file)).toEqual([`dunnings/${broken.id}.json`]);
    expect(JSON.parse(await text(await root.getDirectoryHandle('dunnings'), `${a.id}.json`)).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('the daily backup holds the dunnings as well', async () => {
    const a = dunning();
    must(await repo.writeBackup('2026-10-31', { company, ...noRecords, dunnings: [a] }));
    expect((await backupLines('2026-10-31')).filter((l) => l.kind === 'dunning').map((l) => l.record)).toEqual([JSON.parse(JSON.stringify(a))]);
  });
});

describe('receipts', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4 Beleg Telekom');
  const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer());

  it('writes a receipt into belege/<year>/ and reads it back', async () => {
    must(await repo.writeReceipt('2026', 'x.pdf', pdf));
    const file = must(await repo.readReceipt('2026', 'x.pdf'));
    expect(await bytesOf(file)).toEqual(pdf);
  });

  it('writing the same receipt again keeps the file, but a file of that name with other content is a conflict', async () => {
    must(await repo.writeReceipt('2026', 'x.pdf', pdf));
    must(await repo.writeReceipt('2026', 'x.pdf', pdf));
    const other = await repo.writeReceipt('2026', 'x.pdf', new TextEncoder().encode('anderer Inhalt'));
    expect(other.ok ? null : other.error.kind).toBe('conflict');
    expect(await bytesOf(must(await repo.readReceipt('2026', 'x.pdf')))).toEqual(pdf);
  });

  it('refuses a year or a name that leaves the folder, before it writes or reads anything', async () => {
    for (const [year, name] of [
      ['../2026', 'x.pdf'],
      ['2026', '../x.pdf'],
      ['2026', 'a/b.pdf'],
    ] as const) {
      expect((await repo.writeReceipt(year, name, pdf)).ok, `${year}/${name}`).toBe(false);
      expect((await repo.readReceipt(year, name)).ok, `${year}/${name}`).toBe(false);
    }
  });

  it('reports a receipt that is not there as not found', async () => {
    const r = await repo.readReceipt('2026', 'fehlt.pdf');
    expect(r.ok ? null : r.error.kind).toBe('notFound');
  });
});

describe('payouts in the folder', () => {
  const payer = makeContact(sampleContact({ name: 'Apple Distribution International' }));
  const payout = () => makePayout({ ...samplePayout(company.bank.defaultAccountId, payer.id) });

  it('saves and loads payouts, deleted ones included', async () => {
    const a = payout();
    const b = { ...payout(), deletedAt: nowIso() };
    must(await repo.savePayout(a));
    must(await repo.savePayout(b));
    const { payouts, issues } = must(await new FsRepository(root.asHandle()).loadPayouts());
    expect(issues).toEqual([]);
    expect(payouts.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(JSON.parse(await text(await root.getDirectoryHandle('payouts'), `${a.id}.json`)).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('a broken payout file is reported, the others still load', async () => {
    const good = payout();
    must(await repo.savePayout(good));
    const dir = await root.getDirectoryHandle('payouts');
    const broken = payout();
    ((await dir.getFileHandle(`${broken.id}.json`, { create: true })) as MemFile).content = new Blob([JSON.stringify({ ...broken, taxTreatment: 'guess' })]);
    const { payouts, issues } = must(await new FsRepository(root.asHandle()).loadPayouts());
    expect(payouts.map((p) => p.id)).toEqual([good.id]);
    expect(issues.map((i) => i.file)).toEqual([`payouts/${broken.id}.json`]);
  });

  it('merges a payout changed on another device, and a deletion survives a later edit elsewhere', async () => {
    const p = payout();
    must(await repo.savePayout(p));
    const other = new FsRepository(root.asHandle());
    const [theirs] = must(await other.loadPayouts()).payouts;
    const at = nowIso();
    must(await other.savePayout({ ...theirs!, deletedAt: at, fieldUpdatedAt: { ...theirs!.fieldUpdatedAt, deletedAt: at } }));
    const mine = { ...p, note: 'later note', fieldUpdatedAt: { ...p.fieldUpdatedAt, note: nowIso() } };
    const written = must(await repo.savePayout(mine));
    expect(written.note).toBe('later note');
    expect(written.deletedAt).not.toBeNull();
  });
});

describe('audit lines of payouts', () => {
  it('appends the lines about a payout to the audit log of its month', async () => {
    const id = brandId<'PayoutId'>('0f8fad5b-d9cb-469f-a165-70867728950e');
    const payerId = brandId<'ContactId'>('1f8fad5b-d9cb-469f-a165-70867728950e');
    const payout = { id, date: '2026-11-03', amount: cents(123_456), payerId, taxTreatment: 'euB2bNotTaxable' } as const;
    must(await repo.appendAudit('2026-11', { at: '2026-11-03T10:00:00.000Z', action: 'bookPayout', payout, device: 'dev-1' }));
    must(await repo.appendAudit('2026-11', { at: '2026-11-04T10:00:00.000Z', action: 'deletePayout', payout, device: 'dev-1' }));
    const audit = await (await (await root.getDirectoryHandle('audit')).getFileHandle('2026-11.jsonl')).getFile();
    const lines = (await audit.text()).trim().split('\n').map((l) => JSON.parse(l) as { action: string; payout: { id: string } });
    expect(lines.map((l) => l.action)).toEqual(['bookPayout', 'deletePayout']);
    expect(lines[0]?.payout.id).toBe(id);
  });
});

describe('audit lines of receipts', () => {
  it('appends a line about a receipt to the audit log of its month and keeps the lines before it', async () => {
    const expenseId = brandId<'ExpenseId'>('0f8fad5b-d9cb-469f-a165-70867728950e');
    must(await repo.appendAudit('2026-10', { at: '2026-10-28T10:00:00.000Z', action: 'attachReceipt', expenseId, receipt: { kind: 'link', url: 'https://cloud.example/x.pdf' }, device: 'dev-1' }));
    must(await repo.appendAudit('2026-10', { at: '2026-10-29T10:00:00.000Z', action: 'detachReceipt', expenseId, receipt: { kind: 'link', url: 'https://cloud.example/x.pdf' }, device: 'dev-1' }));
    const audit = await (await (await root.getDirectoryHandle('audit')).getFileHandle('2026-10.jsonl')).getFile();
    const lines = (await audit.text()).trim().split('\n').map((l) => JSON.parse(l) as { action: string });
    expect(lines.map((l) => l.action)).toEqual(['attachReceipt', 'detachReceipt']);
  });
});

describe('listFolder', () => {
  it('lists every file of the folder with its path and size, nested ones included, and skips hidden files', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4 Beleg');
    must(await repo.writeReceipt('2026', 'x.pdf', pdf));
    await writeFile(root.asHandle(), '.DS_Store', 'versteckt');
    const files = must(await repo.listFolder());
    expect(files.map((f) => f.path)).toEqual(['belege/2026/x.pdf', 'company.json']);
    expect(files[0]!.size).toBe(pdf.length);
    expect(new TextDecoder().decode(await files[0]!.read())).toBe('%PDF-1.4 Beleg');
  });

  it('reads no bytes while listing: a file is read only when the archive is written (#80)', async () => {
    must(await repo.writeReceipt('2026', 'x.pdf', new Uint8Array(1_000)));
    const arrayBuffer = vi.spyOn(Blob.prototype, 'arrayBuffer');
    try {
      const files = must(await repo.listFolder());
      expect(arrayBuffer).not.toHaveBeenCalled();
      await files[0]!.read();
      expect(arrayBuffer).toHaveBeenCalledOnce();
    } finally {
      arrayBuffer.mockRestore();
    }
  });
});

describe('classifyError', () => {
  it('a file held by another program (Excel, a virus scanner, the sync client) is locked, a reason to try again (#94)', () => {
    for (const name of ['NoModificationAllowedError', 'NotReadableError', 'InvalidStateError']) expect(classifyError(new DOMException('in use', name))).toBe('locked');
    expect(classifyError(new DOMException('denied', 'NotAllowedError'))).toBe('permission');
    expect(classifyError(new Error('boom'))).toBe('other');
  });
});

describe('the key of the emergency copy (#69)', () => {
  const stored = async () => (await (await (await root.getDirectoryHandle('.kontor')).getFileHandle('emergency-copy.key')).getFile()).text();

  it('is made on first use in .kontor/emergency-copy.key, and read back after that, also by another window', async () => {
    const key = must(await repo.copyKey());
    expect(key).toHaveLength(32);
    expect((await stored()).trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(must(await repo.copyKey())).toEqual(key);
    expect(must(await new FsRepository(root.asHandle()).copyKey())).toEqual(key);
  });

  it('two folders get different keys', async () => {
    const other = new FsRepository(new MemDir('y').asHandle());
    expect(must(await other.copyKey())).not.toEqual(must(await repo.copyKey()));
  });

  it('a damaged key file is replaced by a new key', async () => {
    const dir = await root.getDirectoryHandle('.kontor', { create: true });
    await writeFile(dir.asHandle(), 'emergency-copy.key', 'not a key');
    const key = must(await repo.copyKey());
    expect(key).toHaveLength(32);
    expect((await stored()).trim()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is hidden: an otherwise empty folder stays empty, and the exit archive leaves it out', async () => {
    const empty = new FsRepository(new MemDir('x').asHandle());
    must(await empty.copyKey());
    expect(must(await empty.isEmpty())).toBe(true);
    must(await repo.copyKey());
    expect(must(await repo.listFolder()).some((f) => f.path.startsWith('.kontor'))).toBe(false);
  });
});
