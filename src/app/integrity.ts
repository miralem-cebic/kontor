import type { DocumentId } from '../data/ids';
import { integrityFindings, issuedPath, type IntegrityFinding } from '../data/integrity';
import type { Repository, StorageError, StorageErrorKind } from '../data/repository';
import { err, ok, type Result } from '../data/result';
import { NUMBER_RANGES, type DocumentFile, type NumberRange, type Reservation } from '../data/types';
import { sha256Hex } from '../lib/sha256';
import { setIntegrity, useApp } from '../store/appStore';

// The integrity check of what was issued (ADR 0009), on the folder of the open company: record hashes (from the load),
// the PDFs of issued documents, the files nobody owns, and the audit log with its chain. It runs in the background when
// a company is opened, without reading the PDFs, and on demand with them. It reports; it changes no file.

/** The records the check compares the folder with */
export interface FolderRecords {
  documents: readonly DocumentFile[];
  /** Issued documents whose file did not match their record hash when the folder was read */
  changed: readonly DocumentId[];
  /** Files that could not be read at all */
  unreadable: readonly string[];
}

const failed = (error: StorageError) => err(error);

/**
 * Reads the folder in the order the issue flow writes it backwards: the log first, then the documents (`records`, taken
 * only then), then the PDFs and the range files. A document issued while the check runs then has its record, PDF and
 * reservation in what is read after its line, and is no finding. `readFiles`: also read the PDF and the XML of
 * every issued document for their SHA-256.
 */
export async function checkFolder(repo: Repository, records: () => FolderRecords, readFiles: boolean): Promise<Result<IntegrityFinding[], StorageError>> {
  const audit = await repo.readAuditLog();
  if (!audit.ok) return failed(audit.error);
  const { documents, changed, unreadable } = records();
  const issuedFiles: Record<NumberRange, string[]> = { invoice: [], quote: [] };
  const reservations: Record<NumberRange, Reservation[]> = { invoice: [], quote: [] };
  for (const range of NUMBER_RANGES) {
    const listed = await repo.listIssuedFiles(range);
    if (!listed.ok) return failed(listed.error);
    issuedFiles[range] = listed.value;
    const numbering = await repo.readNumbering(range);
    if (!numbering.ok) return failed(numbering.error);
    reservations[range] = numbering.value?.reservations ?? [];
  }
  let fileSha256: Map<string, string> | null = null;
  if (readFiles) {
    fileSha256 = new Map();
    for (const doc of documents) {
      if (!doc.issued) continue;
      for (const ref of [doc.issued.pdf, doc.issued.xml]) {
        if (!ref || !issuedFiles[doc.kind].includes(ref.file)) continue;
        const bytes = await repo.readIssuedFile(doc.kind, ref.file);
        if (!bytes.ok) return failed(bytes.error);
        fileSha256.set(issuedPath(doc.kind, ref.file), await sha256Hex(bytes.value.slice()));
      }
    }
  }
  return ok(integrityFindings({ documents, changed, unreadable, issuedFiles, reservations, audit: audit.value, fileSha256 }));
}

/** The issued documents whose file had changed when the open company was read; the check on demand reports them again */
let changedAtOpen: { companyId: string; changed: readonly DocumentId[] } | null = null;

/** The records of the open company as the store holds them, taken when the check asks for them */
function storeRecords(changed: readonly DocumentId[]): FolderRecords {
  const { documents, loadIssues } = useApp.getState();
  return { documents: [...documents.values()], changed, unreadable: loadIssues.map((i) => i.file) };
}

/** Session: right after a company was opened, in the background; `changed` comes from its load. Never reads the PDFs. */
export async function checkOpenedCompany(repo: Repository, changed: readonly DocumentId[]): Promise<void> {
  const companyId = useApp.getState().company?.id;
  if (!companyId) return;
  changedAtOpen = { companyId, changed };
  const result = await checkFolder(repo, () => storeRecords(changed), false);
  // another company may be open by now
  if (useApp.getState().company?.id !== companyId) return;
  if (!result.ok) return console.warn('The integrity check could not read the folder', result.error.cause);
  if (result.value.length) console.warn('Integrity check', result.value);
  setIntegrity(result.value);
}

/** Settings: the whole check of the open company, with the SHA-256 of every PDF; `issued` is how many issued documents it checked */
export async function checkIntegrityNow(repo: Repository | null): Promise<Result<{ issued: number; findings: number }, StorageErrorKind>> {
  const companyId = useApp.getState().company?.id;
  if (!repo || !companyId) return err('notFound');
  const changed = changedAtOpen?.companyId === companyId ? changedAtOpen.changed : [];
  let issued = 0;
  const result = await checkFolder(
    repo,
    () => {
      const records = storeRecords(changed);
      issued = records.documents.filter((d) => d.issued).length;
      return records;
    },
    true,
  );
  if (useApp.getState().company?.id !== companyId) return err('notFound');
  if (!result.ok) return err(result.error.kind);
  setIntegrity(result.value);
  return ok({ issued, findings: result.value.length });
}
