// What the browser does with a file or a link: a download, and the mail program opened with a mailto: link. Only
// src/domain/links.ts builds the link; a href from anywhere else stays forbidden (CLAUDE.md, "Links").

/** Saves bytes as a file through the browser's download. The URL is kept until the download has started. */
export function saveFile(bytes: Uint8Array | Blob, fileName: string, type: string): void {
  const url = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes.slice()], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // the download has started; the URL is only needed until then
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Where a large file goes: a file on disk that the person chose, the download, or nowhere (the dialog was cancelled) */
export type SaveTarget = { kind: 'file'; writable: FileSystemWritableFileStream } | { kind: 'download' } | { kind: 'cancelled' };

/**
 * Asks where to save a file, so that a large file is written straight to disk instead of being made in the memory of
 * the tab first (Chrome and Edge, `showSaveFilePicker`). The download when the browser has no such dialog, or does not
 * open it now because the click that asked for it is too long ago. Other errors (the file cannot be written) are thrown.
 */
export async function chooseSaveFile(fileName: string, type: string, description: string): Promise<SaveTarget> {
  const extension = fileName.slice(fileName.lastIndexOf('.'));
  if (typeof window.showSaveFilePicker !== 'function') return { kind: 'download' };
  try {
    const handle = await window.showSaveFilePicker({ id: 'kontor-export', suggestedName: fileName, types: [{ description, accept: { [type]: [extension] } }] });
    return { kind: 'file', writable: await handle.createWritable() };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return { kind: 'cancelled' };
    if (e instanceof DOMException && (e.name === 'SecurityError' || e.name === 'NotAllowedError')) return { kind: 'download' };
    throw e;
  }
}

/** Opens the mail program with a mailto: link from domain/links.ts (`mailtoHref`) */
export function openMailLink(href: string): void {
  const link = document.createElement('a');
  link.href = href;
  document.body.append(link);
  link.click();
  link.remove();
}
