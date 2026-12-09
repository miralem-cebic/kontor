import { format } from 'date-fns';
import { BACKUP_EXTENSION } from './backup';
import type { Repository, StorageError } from './repository';
import { ok, type Result } from './result';
import type { BackupSnapshot } from './types';

// Upkeep of the company folder: one backup per day of every record. The newest 14 are kept, as long as they take no more
// than 500 MB together; the newest is always kept (#93). This is the only module that removes files physically
// (backups beyond the retention).

export const KEEP_BACKUPS = 14;
/** The most the kept daily backups take together, so that a large company does not fill the synchronised folder */
export const KEEP_BACKUP_BYTES = 500 * 1024 ** 2;
const DAILY = /^\d{4}-\d{2}-\d{2}$/;

/** How many daily backups are kept, and how many bytes they may take together */
export interface BackupRetention {
  count: number;
  bytes: number;
}

/**
 * Writes today's backup unless one exists already (whoever opens the folder first that day; a backup of an earlier
 * version counts too, an empty file does not). Then removes the oldest daily backups beyond the retention. Returns the
 * name or null.
 */
export async function dailyBackup(repo: Repository, snapshot: BackupSnapshot, now = new Date(), keep: BackupRetention = { count: KEEP_BACKUPS, bytes: KEEP_BACKUP_BYTES }): Promise<Result<string | null, StorageError>> {
  const day = format(now, 'yyyy-MM-dd');
  const before = await repo.listBackups();
  if (!before.ok) return before;
  // the browser creates the file before its content arrives: an empty one of today was cut off and is written again
  if (before.value.some((b) => b.name === day && b.size > 0)) return ok(null);
  const written = await repo.writeBackup(day, snapshot);
  if (!written.ok) {
    // the empty file of the failed attempt would count as today's backup; the next attempt writes it
    await repo.removeBackup(`${day}${BACKUP_EXTENSION}`);
    return written;
  }
  // listed again for the size of the new one; newest first, so the bytes only grow and once one is too many, all older are
  const after = await repo.listBackups();
  if (!after.ok) return after;
  let bytes = 0;
  for (const [i, backup] of after.value.filter((b) => DAILY.test(b.name)).entries()) {
    bytes += backup.size;
    if (i === 0 || (i < keep.count && bytes <= keep.bytes)) continue;
    const removed = await repo.removeBackup(backup.file);
    if (!removed.ok) return removed;
  }
  return ok(day);
}
