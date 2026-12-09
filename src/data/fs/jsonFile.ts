/** Writes JSON (pretty-printed, trailing newline) and returns the file's new lastModified. */
export const writeJson = (dir: FileSystemDirectoryHandle, name: string, data: unknown): Promise<number> =>
  writeFile(dir, name, JSON.stringify(data, null, 2) + '\n');

/** Writes a file in one go: the browser writes to a temporary file and replaces the target on close. */
export async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: string | Blob): Promise<number> {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => undefined);
    throw e;
  }
  return (await fh.getFile()).lastModified;
}

/** Writes a file from a stream, chunk by chunk, so that it is never whole in memory; like `writeFile`, the target is replaced on close */
export async function writeStream(dir: FileSystemDirectoryHandle, name: string, data: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<number> {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  const reader = data.getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) await w.write(next.value);
    await w.close();
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    await w.abort().catch(() => undefined);
    throw e;
  }
  return (await fh.getFile()).lastModified;
}
