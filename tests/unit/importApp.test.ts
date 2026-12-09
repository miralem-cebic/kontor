import { beforeEach, describe, expect, it } from 'vitest';
import { planImport, runImport, undoImport, type ImportSheet } from '../../src/app/imports';
import * as A from '../../src/store/appStore';
import { sampleCompany, sampleItem } from './fixtures';

// Importing writes the rows that are fine as one batch, and undoing takes the batch back. Each used to be one store
// update per row, each copying the whole collection: 3,000 rows took 4 s to write and 12 s to take back (#91).

const none: A.CompanyRecords = { contacts: [], items: [], documents: [], payments: [], dunnings: [], quoteStatuses: [], expenses: [], payouts: [] };

beforeEach(() => {
  A.resetApp();
  A.loadCompany(sampleCompany(), none);
});

/** Counts the store updates while `run` runs */
function updatesDuring<T>(run: () => T): { result: T; updates: number } {
  let updates = 0;
  const unsubscribe = A.useApp.subscribe(() => updates++);
  try {
    return { result: run(), updates };
  } finally {
    unsubscribe();
  }
}

describe('importing a large file (#91)', () => {
  it('writes 5,000 contacts in one store update and takes them back in one', () => {
    const sheet: ImportSheet = { header: ['Name', 'E-Mail'], rows: Array.from({ length: 5_000 }, (_, i) => [`Kunde ${i}`, `k${i}@example.de`]) };
    const plan = planImport('contacts', sheet, { name: 0, email: 1 }, 'de');
    const imported = updatesDuring(() => runImport(plan));
    expect(imported.result).toMatchObject({ imported: 5_000, skipped: 0 });
    expect(imported.updates).toBe(1);
    const contacts = [...A.useApp.getState().contacts.values()];
    expect(contacts).toHaveLength(5_000);
    expect(new Set(contacts.map((c) => c.customerNumber)).size).toBe(5_000);
    expect(contacts.every((c) => c.importBatchId === imported.result.batch)).toBe(true);

    const undone = updatesDuring(() => undoImport('contacts', imported.result.batch!));
    expect(undone).toEqual({ result: 5_000, updates: 1 });
    const removed = [...A.useApp.getState().contacts.values()];
    expect(removed.every((c) => c.deletedAt !== null && c.fieldUpdatedAt.deletedAt === c.deletedAt)).toBe(true);
  });

  it('writes the items of an import in one store update and takes them back in one, leaving other items alone', () => {
    const own = A.addItem(sampleItem({ number: 'X-1' }));
    const sheet: ImportSheet = { header: ['Name', 'Preis'], rows: Array.from({ length: 2_000 }, (_, i) => [`Leistung ${i}`, '10,00']) };
    const plan = planImport('items', sheet, { name: 0, netPrice: 1 }, 'de');
    const imported = updatesDuring(() => runImport(plan));
    expect(imported.result.imported).toBe(2_000);
    expect(imported.updates).toBe(1);
    const undone = updatesDuring(() => undoImport('items', imported.result.batch!));
    expect(undone).toEqual({ result: 2_000, updates: 1 });
    expect(A.useApp.getState().items.get(own)?.deletedAt).toBeNull();
  });

  it('a plan without a row that is fine changes nothing', () => {
    const plan = planImport('contacts', { header: ['Name'], rows: [['']] }, { name: 0 }, 'de');
    const run = updatesDuring(() => runImport(plan));
    expect(run).toEqual({ result: { batch: null, imported: 0, skipped: 1 }, updates: 0 });
  });
});
