// The exit archive (F12, "Exit at any time"): a ZIP file of the company folder as it is, every list as CSV, and a readme.
// The folder is read through the session's repository; unsaved changes are written first, so the archive holds the
// state the person sees. When a change cannot be written, the archive is refused, unless the person asks for the folder
// as it is (without that change): leaving is possible exactly when something is wrong with the folder (#95). The
// archive is written straight into a file the person chooses, a few files at a time, so that a large folder never sits
// in the memory of the tab (#92); only when the browser offers no such file, it is made in memory and downloaded. It
// changes nothing in the folder.

import { archiveTooLarge, exitArchive } from '../data/export/exit';
import { writeZipTo, zipBlob } from '../data/export/zip';
import { classifyError, type StorageErrorKind } from '../data/repository';
import { isoDateOf } from '../domain/dates';
import { t } from '../i18n';
import { chooseSaveFile, saveFile, type SaveTarget } from '../lib/browser';
import { allListTables } from './csvExport';
import { useApp } from '../store/appStore';
import { currentRepository, flushWrites } from './session';

/**
 * Why the archive could not be made. `tooLarge`: more bytes than an archive made in memory takes (ARCHIVE_LIMITS);
 * `cancelled`: the person closed the dialog that asks where to save it.
 */
export type ExitFailure = 'notReady' | 'unsaved' | 'tooLarge' | 'cancelled' | StorageErrorKind;

/**
 * The readme at the top of the archive: what the folder is, where the data is, where the format is written down, and
 * the files left out because of their names (#80)
 */
function readme(date: string, skipped: readonly string[]): string {
  const left = skipped.length ? ['', t('exit.readme.skipped'), ...skipped.map((path) => `- ${path}`)] : [];
  return [t('exit.readme.intro', { date }), '', t('exit.readme.folder'), '', t('exit.readme.lists'), '', t('exit.readme.format'), ...left, ''].join('\n');
}

/**
 * Makes the archive of the open company and offers it for saving: the number of files left out because of their names,
 * or the failure. `unsaved` when a change is not in the folder; with `leaveOutUnsaved`, the folder is exported as it is
 * all the same.
 */
export async function exportCompanyArchive(leaveOutUnsaved = false): Promise<{ ok: true; skipped: number } | { ok: false; failure: ExitFailure }> {
  const fail = (failure: ExitFailure) => ({ ok: false as const, failure });
  const repo = currentRepository();
  if (!repo) return fail('notReady');
  const saved = await flushWrites();
  if (!leaveOutUnsaved && (!saved || useApp.getState().unsaved.length > 0)) return fail('unsaved');
  const today = isoDateOf(new Date());
  const fileName = `kontor-${today}.zip`;
  // asked before the folder is listed, which takes a while for a large folder, while the click still counts
  let target: SaveTarget;
  try {
    target = await chooseSaveFile(fileName, 'application/zip', t('exit.fileType'));
  } catch (e) {
    console.error('Could not open the file for the archive', e);
    return fail(classifyError(e));
  }
  if (target.kind === 'cancelled') return fail('cancelled');
  const abort = async () => {
    if (target.kind === 'file') await target.writable.abort().catch(() => undefined);
  };
  const listed = await repo.listFolder();
  if (!listed.ok) {
    await abort();
    return fail(listed.error.kind);
  }
  if (target.kind === 'download' && archiveTooLarge(listed.value)) return fail('tooLarge');
  const { entries, skipped } = exitArchive(listed.value, allListTables(), (left) => readme(today, left));
  try {
    if (target.kind === 'file') {
      const { writable } = target;
      await writeZipTo(entries, (chunk) => writable.write(chunk));
      await writable.close();
    } else saveFile(await zipBlob(entries, 'application/zip'), fileName, 'application/zip');
  } catch (e) {
    // a file changed or vanished while it was read (a sync client), or the disk is full
    console.error('Could not write the archive', e);
    await abort();
    return fail(classifyError(e));
  }
  return { ok: true, skipped: skipped.length };
}
