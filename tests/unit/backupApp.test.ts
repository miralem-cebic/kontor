import { beforeEach, describe, expect, it } from 'vitest';
import { backUpCompany } from '../../src/app/backup';
import { FsRepository } from '../../src/data/fs/FsRepository';
import { MemDir } from '../../src/data/fs/memoryFs';
import type { Repository } from '../../src/data/repository';
import { err, must } from '../../src/data/result';
import * as A from '../../src/store/appStore';
import { sampleCompany } from './fixtures';

// The daily backup runs after the company opened. When it cannot be written, the sidebar says so (#93); before, the
// failure only went to the console and the person never learned that there was no backup any more.

const none: A.CompanyRecords = { contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] };
let root: MemDir;
let repo: FsRepository;

beforeEach(async () => {
  root = new MemDir('c');
  repo = new FsRepository(root.asHandle());
  const company = sampleCompany();
  must(await repo.createCompany(company, []));
  A.resetApp();
  A.loadCompany(company, none);
});

/** The repository, with writing the backup failing as the folder would when it is full */
const full = (): Repository => Object.assign(Object.create(repo) as FsRepository, { writeBackup: async () => err({ kind: 'quota' as const, cause: new DOMException('full', 'QuotaExceededError') }) });

describe('backUpCompany (#93)', () => {
  it('a backup that cannot be written is reported in the store, and a later one that works clears it', async () => {
    await backUpCompany(full(), new Date(2026, 9, 21));
    expect(A.useApp.getState().backupFailed).toBe('quota');
    await backUpCompany(repo, new Date(2026, 9, 21));
    expect(A.useApp.getState().backupFailed).toBeNull();
    expect(must(await repo.listBackups()).map((b) => b.name)).toEqual(['2026-10-21']);
  });

  it('writes no backup while files of the folder could not be read, and reports no failure for it (#96)', async () => {
    A.setLoadIssues([{ file: 'contacts/x.json', message: 'broken' }]);
    await backUpCompany(repo, new Date(2026, 9, 21));
    expect(must(await repo.listBackups())).toEqual([]);
    expect(A.useApp.getState().backupFailed).toBeNull();
  });
});
