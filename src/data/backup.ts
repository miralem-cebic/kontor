// The daily backup, backups/<YYYY-MM-DD>.jsonl.gz (#93): every record of the company as one line of compact JSON,
// compressed with gzip, which any archive program opens. The pretty-printed single JSON file it replaces was 135 MB for
// a company of ten years, was built as one string (which the browser cannot hold beyond about 75,000 invoices) and
// blocked the page while it was made. One line per record keeps every string small, the lines are made in chunks while
// the file is written, and gzip packs the repeated keys and the snapshots of issued documents to a fraction.

import { SCHEMA_VERSION } from './schema';
import type { BackupLine, BackupSnapshot } from './types';

/** The ending of the file name of a backup */
export const BACKUP_EXTENSION = '.jsonl.gz';

/** The lines of a backup: the header, the company, then the records of each collection */
export function* backupLines(snapshot: BackupSnapshot, createdAt: string): Generator<BackupLine> {
  yield { kind: 'backup', schemaVersion: SCHEMA_VERSION, createdAt };
  yield { kind: 'company', record: snapshot.company };
  for (const record of snapshot.contacts) yield { kind: 'contact', record };
  for (const record of snapshot.items) yield { kind: 'item', record };
  for (const record of snapshot.documents) yield { kind: 'document', record };
  for (const record of snapshot.payments) yield { kind: 'payment', record };
  for (const record of snapshot.dunnings) yield { kind: 'dunning', record };
  for (const record of snapshot.quoteStatuses) yield { kind: 'quoteStatus', record };
  for (const record of snapshot.expenses) yield { kind: 'expense', record };
  for (const record of snapshot.payouts) yield { kind: 'payout', record };
}

/** About how many characters of JSON are made at a time; the file is written between two chunks */
const CHUNK_CHARS = 256 * 1024;

/** The bytes of the backup file as a stream: the lines, made a chunk at a time when the writer asks for them, gzipped */
export function backupStream(snapshot: BackupSnapshot, createdAt: string): ReadableStream<Uint8Array<ArrayBuffer>> {
  const lines = backupLines(snapshot, createdAt);
  const encoder = new TextEncoder();
  const text = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      let chunk = '';
      for (let next = lines.next(); !next.done; next = lines.next()) {
        chunk += `${JSON.stringify(next.value)}\n`;
        if (chunk.length >= CHUNK_CHARS) {
          controller.enqueue(encoder.encode(chunk));
          return;
        }
      }
      if (chunk) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return text.pipeThrough(new CompressionStream('gzip'));
}
