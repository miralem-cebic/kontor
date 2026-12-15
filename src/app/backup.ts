// The daily backup of the open company (#93): the state in the store, written to backups/ of its folder once a day by
// data/maintenance.ts. A failure is kept in the store, so the sidebar can say that there is no backup today; before, it
// only went to the console.

import { dailyBackup } from '../data/maintenance';
import type { Repository } from '../data/repository';
import { setBackupFailed, useApp } from '../store/appStore';

/**
 * Backs up the state in the store. Errors here must not disturb the work. While files of the folder cannot be read, the
 * state is known to be incomplete: no backup is written, so that the older, complete ones are not pushed out of the
 * ones that are kept (#96). The notice of the unreadable files says so.
 */
export async function backUpCompany(repo: Repository, now = new Date()): Promise<void> {
  const { company, contacts, items, documents, payments, dunnings, quoteStatuses, expenses, payouts, loadIssues } = useApp.getState();
  if (!company) return;
  if (loadIssues.length) return console.warn('No daily backup: some files of the folder could not be read');
  const res = await dailyBackup(
    repo,
    {
      company,
      contacts: [...contacts.values()],
      items: [...items.values()],
      documents: [...documents.values()],
      payments: [...payments.values()],
      dunnings: [...dunnings.values()],
      quoteStatuses: [...quoteStatuses.values()],
      expenses: [...expenses.values()],
      payouts: [...payouts.values()],
    },
    now,
  );
  // the company may have been closed meanwhile; its successor gets its own backup
  if (useApp.getState().company?.id !== company.id) return;
  setBackupFailed(res.ok ? null : res.error.kind);
  if (!res.ok) console.warn('Backup of the company folder failed', res.error.cause);
}
