import { beforeEach, describe, expect, it } from 'vitest';
import { FsRepository } from '../../src/data/fs/FsRepository';
import { MemDir, MemFile } from '../../src/data/fs/memoryFs';
import { dailyBackup, KEEP_BACKUP_BYTES, KEEP_BACKUPS } from '../../src/data/maintenance';
import { must } from '../../src/data/result';
import { makeContact, makeInvoice, makeItem, makePayout, makeQuote, SCHEMA_VERSION } from '../../src/data/schema';
import { sampleCompany, sampleContact, sampleInvoice, sampleIssued, sampleItem, samplePayout, sampleQuote } from './fixtures';

let root: MemDir;
let repo: FsRepository;
const snapshot = { company: sampleCompany(), contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] };

beforeEach(() => {
  root = new MemDir('c');
  repo = new FsRepository(root.asHandle());
});

/** The text of backups/<day>.jsonl.gz, unpacked */
async function backupText(day: string): Promise<string> {
  const file = await (await (await root.getDirectoryHandle('backups')).getFileHandle(`${day}.jsonl.gz`)).getFile();
  return new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

/** The lines of a backup, each parsed */
const backupLines = async (day: string): Promise<{ kind: string; record?: { id: string } }[]> =>
  (await backupText(day))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** A backup file of an earlier version of kontor (pretty-printed JSON) with the given size */
async function oldBackup(day: string, size: number) {
  const dir = await root.getDirectoryHandle('backups', { create: true });
  ((await dir.getFileHandle(`${day}.json`, { create: true })) as MemFile).content = new Blob([' '.repeat(size)]);
}

describe('dailyBackup', () => {
  it('writes one backup per day', async () => {
    const day = new Date(2026, 9, 21, 9);
    expect(must(await dailyBackup(repo, snapshot, day))).toBe('2026-10-21');
    expect(must(await dailyBackup(repo, snapshot, new Date(2026, 9, 21, 18)))).toBeNull();
    expect(must(await repo.listBackups())).toHaveLength(1);
  });

  it(`keeps the newest ${KEEP_BACKUPS} daily backups and leaves other files alone`, async () => {
    must(await repo.writeBackup('before-import', snapshot));
    for (let d = 1; d <= 20; d++) must(await dailyBackup(repo, snapshot, new Date(2026, 9, d, 12)));
    const names = must(await repo.listBackups()).map((b) => b.name);
    expect(names).toContain('before-import');
    const daily = names.filter((n) => /^\d{4}-/.test(n));
    expect(daily).toHaveLength(KEEP_BACKUPS);
    expect(daily[0]).toBe('2026-10-20');
    expect(daily.at(-1)).toBe('2026-10-07');
  });

  it('the backup holds the company, its contacts, items and documents', async () => {
    const contact = makeContact(sampleContact());
    const item = makeItem(sampleItem());
    const quote = makeQuote(contact.id, sampleQuote());
    must(await dailyBackup(repo, { ...snapshot, contacts: [contact], items: [item], documents: [quote] }, new Date(2026, 9, 21)));
    const lines = await backupLines('2026-10-21');
    expect(lines.find((l) => l.kind === 'company')?.record?.id).toBe(snapshot.company.id);
    expect(lines.filter((l) => l.kind === 'contact').map((l) => l.record?.id)).toEqual([contact.id]);
    expect(lines.filter((l) => l.kind === 'item').map((l) => l.record?.id)).toEqual([item.id]);
    expect(lines.filter((l) => l.kind === 'document').map((l) => l.record?.id)).toEqual([quote.id]);
  });

  it('the backup holds the payouts', async () => {
    const payout = makePayout(samplePayout(snapshot.company.bank.defaultAccountId, makeContact(sampleContact()).id));
    must(await dailyBackup(repo, { ...snapshot, payouts: [payout] }, new Date(2026, 9, 21)));
    expect((await backupLines('2026-10-21')).filter((l) => l.kind === 'payout').map((l) => l.record?.id)).toEqual([payout.id]);
  });
});

describe('the size of the backups (#93)', () => {
  it('writes one line of compact JSON per record, header first, compressed with gzip', async () => {
    const customer = makeContact(sampleContact());
    const invoices = Array.from({ length: 200 }, (_, i) => ({ ...makeInvoice(customer.id, snapshot.company.bank.defaultAccountId, sampleInvoice(), null), issued: sampleIssued(`RE-2026-${i}`) }));
    must(await dailyBackup(repo, { ...snapshot, contacts: [customer], documents: invoices }, new Date(2026, 9, 21)));
    const text = await backupText('2026-10-21');
    const lines = text.split('\n');
    expect(lines.at(-1)).toBe('');
    expect(JSON.parse(lines[0]!)).toMatchObject({ kind: 'backup', schemaVersion: SCHEMA_VERSION });
    expect(lines.slice(1, -1).map((l) => JSON.parse(l).kind)).toEqual(['company', 'contact', ...invoices.map(() => 'document')]);
    // compact: no line breaks inside a record; the snapshots of issued invoices repeat, so gzip packs them well
    expect(lines).toHaveLength(1 + 1 + 1 + invoices.length + 1);
    const stored = must(await repo.listBackups())[0]!;
    expect(stored).toMatchObject({ name: '2026-10-21', file: '2026-10-21.jsonl.gz' });
    expect(stored.size).toBeLessThan(text.length / 10);
  });

  it(`keeps the daily backups within ${KEEP_BACKUP_BYTES / 1024 ** 2} MB, newest first, and removes old ones of the earlier format too`, async () => {
    for (let d = 1; d <= 5; d++) await oldBackup(`2026-10-0${d}`, 10_000);
    must(await dailyBackup(repo, snapshot, new Date(2026, 9, 6), { count: KEEP_BACKUPS, bytes: 25_000 }));
    expect(must(await repo.listBackups()).map((b) => b.file)).toEqual(['2026-10-06.jsonl.gz', '2026-10-05.json', '2026-10-04.json']);
  });

  it('keeps the newest backup even when it alone is above the limit', async () => {
    await oldBackup('2026-10-01', 10);
    must(await dailyBackup(repo, snapshot, new Date(2026, 9, 2), { count: KEEP_BACKUPS, bytes: 1 }));
    expect(must(await repo.listBackups()).map((b) => b.file)).toEqual(['2026-10-02.jsonl.gz']);
  });

  it('a backup of an earlier version counts for its day: no second one is written', async () => {
    await oldBackup('2026-10-21', 100);
    expect(must(await dailyBackup(repo, snapshot, new Date(2026, 9, 21)))).toBeNull();
  });

  it('a backup that fails while it is written leaves no empty file, so that trying again writes it', async () => {
    const circular: Record<string, unknown> = { id: 'x' };
    circular['self'] = circular;
    const failed = await dailyBackup(repo, { ...snapshot, contacts: [circular as never] }, new Date(2026, 9, 21));
    expect(failed.ok).toBe(false);
    expect(must(await repo.listBackups())).toEqual([]);
    expect(must(await dailyBackup(repo, snapshot, new Date(2026, 9, 21)))).toBe('2026-10-21');
  });

  it('an empty backup of today, cut off when the tab was closed, does not count: it is written again', async () => {
    const dir = await root.getDirectoryHandle('backups', { create: true });
    await dir.getFileHandle('2026-10-21.jsonl.gz', { create: true });
    expect(must(await dailyBackup(repo, snapshot, new Date(2026, 9, 21)))).toBe('2026-10-21');
    expect(must(await repo.listBackups())[0]?.size).toBeGreaterThan(0);
    expect((await backupLines('2026-10-21'))[1]?.kind).toBe('company');
  });
});
