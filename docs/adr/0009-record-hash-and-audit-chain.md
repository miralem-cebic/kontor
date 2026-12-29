# 0009: Record hash and audit chain

- Status: Accepted
- Date: 2026-12-03

## Context

ADR 0004 makes an issued document immutable and gives its PDF a SHA-256. The record `documents/<id>.json` itself, from which the lists, reports, UStVA and EÜR take their figures, had no hash, and nothing was checked when a folder was opened (#71). The audit log `audit/<YYYY-MM>.jsonl` was read and written again as a whole on every append: two overlapping appends lost a line, a line could be edited or removed without a trace, and a damaged file was carried on unnoticed (#73). A sync client, another device or a person with access to the folder can change any file.

## Decision

- **Record hash.** Issuing gives `issued.recordSha256`: the SHA-256 of the canonical JSON (keys sorted, no whitespace) of the record as written, without `schemaVersion` and without the hash itself. Every load recomputes it from the file content *before* migration, so a later migration that adds a field to documents does not break it. Documents issued before schema version 20 have `null`; no hash is computed for them afterwards, because it would vouch for whatever the file holds now.
- **Written once.** `saveDocument` never writes over a record that the folder holds as issued; the file stays byte for byte as it was issued, like its PDF.
- **Audit entry.** `issue`, `cancel` and `issueQuote` lines carry the `recordSha256` and the `totals` (`net`, `vat`, `gross` in cents).
- **Audit chain.** Every line has `prev`: the SHA-256 of the canonical JSON of the line before it (of its text when it cannot be read), across the month files in order; `null` for the first line of the log. Appends run one at a time per open folder, and each reads the file right before writing it. Damaged lines are kept and reported, never dropped.
- **Integrity check.** When a company is opened, in the background: record hashes, record hashes against the audit log, the PDF (and since schema version 21 the XRechnung) of every issued document present, files in `documents/issued/` and `documents/quotes/` that no issued record owns (a number reserved for a draft is an interrupted issue, not a stranger), files in `audit/` that are not month files (a conflict copy of a sync client), and the audit chain. Reading every PDF for its SHA-256 is on demand (Settings → App), because it reads the whole folder and makes sync clients download placeholders. Findings are listed on the overview, the reports and the taxes, and on the issued document. kontor changes nothing in the files: what is right is for the person to decide.

## Consequences

- A changed, removed or added issued record, PDF or audit line shows up the next time the company is opened, instead of when someone downloads the PDF.
- The hashes are not keyed. Someone who knows the format can recompute a record hash and every later line of the log; the last line of the log can be changed without breaking the chain. The check finds accidents and careless edits; it does not prove that nothing changed. A key in the folder would not help, since whoever can write the files can read it.
- Two devices that append at the same moment can still lose a line (one writer at a time, ADR 0004); a conflict copy of the sync client is reported. A device whose clock is a month behind breaks the chain at the month boundary.
- Writing one file per audit entry (`audit/<YYYY-MM>/<entry>.json`) would merge without loss on sync, but changes the layout every reader and export knows, makes thousands of small files, and the chain forks with two writers anyway. It stays an option if concurrent use is supported one day.
- `mergeDocument` still lets an issued record in the folder win; a changed one is reported by the check.
