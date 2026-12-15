// ZIP writer for the Excel export and the exit archive: stored names in UTF-8, entries stored (method 0) or deflated
// (method 8, "deflate-raw", which the browser's CompressionStream writes). No library: the Excel format is a ZIP file
// with XML entries (ADR 0005 has the same reasoning for the e-invoice library). The dates of the entries are fixed, so
// that the same input gives the same bytes.
//
// An archive of a large company folder has more than 65,535 entries and can be larger than 4 GiB: then the ZIP64
// records hold the counts, sizes and offsets that do not fit the fields of the classic format (#92). The archive is
// handed to a sink a megabyte at a time, so it can go straight into a file on disk; a few entries are read and packed
// ahead while it is written.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** An entry whose bytes are read only when it is written, so that a large archive does not hold every file at once */
export interface LazyZipEntry {
  name: string;
  read: () => Promise<Uint8Array>;
}

/** Takes the bytes of the archive, in order: a file on disk, or the memory */
export type ZipSink = (chunk: Uint8Array<ArrayBuffer>) => Promise<void>;

/** The tables of CRC-32 "slicing by 8": eight bytes per step instead of one */
const CRC_TABLES: Uint32Array = (() => {
  const tables = new Uint32Array(8 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tables[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) {
    let c = tables[n] ?? 0;
    for (let t = 1; t < 8; t++) {
      c = (tables[c & 0xff] ?? 0) ^ (c >>> 8);
      tables[t * 256 + n] = c >>> 0;
    }
  }
  return tables;
})();

/** The CRC-32 of the bytes, as the ZIP format stores it */
export function crc32(data: Uint8Array): number {
  const t = CRC_TABLES;
  const byte = (i: number) => data[i] ?? 0;
  let c = 0xffffffff;
  let i = 0;
  const end8 = data.length - (data.length % 8);
  for (; i < end8; i += 8) {
    const lo = c ^ (byte(i) | (byte(i + 1) << 8) | (byte(i + 2) << 16) | (byte(i + 3) << 24));
    c =
      (t[1792 + (lo & 0xff)] ?? 0) ^
      (t[1536 + ((lo >>> 8) & 0xff)] ?? 0) ^
      (t[1280 + ((lo >>> 16) & 0xff)] ?? 0) ^
      (t[1024 + (lo >>> 24)] ?? 0) ^
      (t[768 + byte(i + 4)] ?? 0) ^
      (t[512 + byte(i + 5)] ?? 0) ^
      (t[256 + byte(i + 6)] ?? 0) ^
      (t[byte(i + 7)] ?? 0);
  }
  for (; i < data.length; i++) c = (t[(c ^ byte(i)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The bytes of several arrays, one after the other */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The bytes deflated without a zlib header ("deflate-raw"), as a ZIP entry stores them */
export async function deflateRaw(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 1 January 1980, the earliest date a ZIP entry can have; the time is midnight */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;

/** The largest value of a 16 and a 32 bit field; a value that does not fit is written as this and kept in ZIP64 */
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
/** Version 2.0 of the format, and 4.5 for an entry or an archive with ZIP64 fields */
const VERSION = 20;
const VERSION_ZIP64 = 45;

/** Files that are compressed already (PDFs, images, archives): deflating them takes time and saves nothing */
const COMPRESSED = /\.(pdf|png|jpe?g|gif|webp|zip|gz|xlsx|docx|odt|ods)$/i;
/** Smaller entries are stored: deflating them would save a few hundred bytes at most, at the cost of a stream each */
const STORE_BELOW = 512;
/** How many entries are read and packed ahead of the one being written */
const AHEAD = 8;
/** How many bytes are handed to the sink at a time (a larger entry goes on its own) */
const CHUNK = 1024 * 1024;

/** An entry ready to be written: its name, CRC, method, size and the bytes as stored */
export interface PackedEntry {
  name: Uint8Array;
  crc: number;
  method: 0 | 8;
  size: number;
  packedSize: number;
}

const encoder = new TextEncoder();

async function pack(entry: ZipEntry | LazyZipEntry): Promise<PackedEntry & { packed: Uint8Array }> {
  const data = 'data' in entry ? entry.data : await entry.read();
  const crc = crc32(data);
  let packed = data;
  let method: 0 | 8 = 0;
  if (data.length >= STORE_BELOW && !COMPRESSED.test(entry.name)) {
    const deflated = await deflateRaw(data);
    if (deflated.length < data.length) {
      packed = deflated;
      method = 8;
    }
  }
  return { name: encoder.encode(entry.name), crc, method, size: data.length, packedSize: packed.length, packed };
}

/** The results of `run` for the items in order, with up to `limit` of them running at once */
async function* ahead<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): AsyncGenerator<R> {
  const pending: Promise<R>[] = [];
  let next = 0;
  const start = () => {
    const p = run(items[next++] as T);
    // a failure is thrown when its turn comes; until then it must not count as unhandled
    p.catch(() => undefined);
    pending.push(p);
  };
  while (next < items.length && pending.length < limit) start();
  while (pending.length > 0) {
    const result = await (pending.shift() as Promise<R>);
    if (next < items.length) start();
    yield result;
  }
}

/** A ZIP64 extra field (header ID 1) with the given 8 byte values */
function zip64Extra(view: DataView, at: number, values: readonly number[]) {
  view.setUint16(at, 0x0001, true);
  view.setUint16(at + 2, values.length * 8, true);
  values.forEach((v, i) => view.setBigUint64(at + 4 + i * 8, BigInt(v), true));
}

/** The local header of an entry, with its name; ZIP64 sizes when the entry is 4 GiB or larger */
function localRecord(e: PackedEntry): Uint8Array<ArrayBuffer> {
  const zip64 = e.size >= MAX32 || e.packedSize >= MAX32;
  const extra = zip64 ? 4 + 16 : 0;
  const bytes = new Uint8Array(30 + e.name.length + extra);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, zip64 ? VERSION_ZIP64 : VERSION, true);
  view.setUint16(6, 0x0800, true); // the names are UTF-8
  view.setUint16(8, e.method, true);
  view.setUint16(10, DOS_TIME, true);
  view.setUint16(12, DOS_DATE, true);
  view.setUint32(14, e.crc, true);
  view.setUint32(18, zip64 ? MAX32 : e.packedSize, true);
  view.setUint32(22, zip64 ? MAX32 : e.size, true);
  view.setUint16(26, e.name.length, true);
  view.setUint16(28, extra, true);
  bytes.set(e.name, 30);
  if (zip64) zip64Extra(view, 30 + e.name.length, [e.size, e.packedSize]);
  return bytes;
}

/** The central directory header of an entry at `offset`, with its name; a size or offset that does not fit goes into ZIP64 */
export function centralRecord(e: PackedEntry, offset: number): Uint8Array<ArrayBuffer> {
  const big = [e.size >= MAX32 ? e.size : null, e.packedSize >= MAX32 ? e.packedSize : null, offset >= MAX32 ? offset : null].filter((v): v is number => v !== null);
  const extra = big.length ? 4 + big.length * 8 : 0;
  const bytes = new Uint8Array(46 + e.name.length + extra);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, big.length ? VERSION_ZIP64 : VERSION, true);
  view.setUint16(6, big.length ? VERSION_ZIP64 : VERSION, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, e.method, true);
  view.setUint16(12, DOS_TIME, true);
  view.setUint16(14, DOS_DATE, true);
  view.setUint32(16, e.crc, true);
  view.setUint32(20, Math.min(e.packedSize, MAX32), true);
  view.setUint32(24, Math.min(e.size, MAX32), true);
  view.setUint16(28, e.name.length, true);
  view.setUint16(30, extra, true);
  view.setUint32(42, Math.min(offset, MAX32), true);
  bytes.set(e.name, 46);
  if (big.length) zip64Extra(view, 46 + e.name.length, big);
  return bytes;
}

/**
 * The end of the archive. When the count, the size or the offset of the central directory does not fit, the ZIP64 end
 * record and its locator come first, and the classic end record has the largest values in their place.
 */
function endRecords(count: number, start: number, size: number): Uint8Array<ArrayBuffer> {
  const zip64 = count >= MAX16 || start >= MAX32 || size >= MAX32;
  const bytes = new Uint8Array((zip64 ? 56 + 20 : 0) + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;
  if (zip64) {
    view.setUint32(0, 0x06064b50, true);
    view.setBigUint64(4, 44n, true); // the size of the rest of this record
    view.setUint16(12, VERSION_ZIP64, true);
    view.setUint16(14, VERSION_ZIP64, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(size), true);
    view.setBigUint64(48, BigInt(start), true);
    view.setUint32(56, 0x07064b50, true);
    view.setBigUint64(56 + 8, BigInt(start + size), true); // where the ZIP64 end record is
    view.setUint32(56 + 16, 1, true);
    at = 76;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, zip64 ? MAX16 : count, true);
  view.setUint16(at + 10, zip64 ? MAX16 : count, true);
  view.setUint32(at + 12, zip64 ? MAX32 : size, true);
  view.setUint32(at + 16, zip64 ? MAX32 : start, true);
  return bytes;
}

/** Collects small parts and hands them to the sink a megabyte at a time; a large part goes on its own, without a copy */
class Chunker {
  private parts: Uint8Array[] = [];
  private size = 0;
  constructor(private readonly sink: ZipSink) {}

  async write(bytes: Uint8Array) {
    if (bytes.length >= CHUNK) {
      await this.flush();
      await this.sink(bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : bytes.slice());
      return;
    }
    this.parts.push(bytes);
    this.size += bytes.length;
    if (this.size >= CHUNK) await this.flush();
  }

  async flush() {
    if (this.size === 0) return;
    const chunk = concatBytes(this.parts);
    this.parts = [];
    this.size = 0;
    await this.sink(chunk);
  }
}

/**
 * Writes the ZIP file of the entries to the sink: local headers and data, then the central directory and its end
 * records. A lazy entry is read shortly before it is written, a few ahead, and its bytes are dropped after that.
 */
export async function writeZipTo(entries: readonly (ZipEntry | LazyZipEntry)[], sink: ZipSink): Promise<void> {
  const out = new Chunker(sink);
  const central: Uint8Array[] = [];
  let offset = 0;
  for await (const entry of ahead(entries, AHEAD, pack)) {
    const local = localRecord(entry);
    central.push(centralRecord(entry, offset));
    await out.write(local);
    await out.write(entry.packed);
    offset += local.length + entry.packedSize;
  }
  let size = 0;
  for (const record of central) {
    await out.write(record);
    size += record.length;
  }
  await out.write(endRecords(entries.length, offset, size));
  await out.flush();
}

/** The ZIP file of the entries in memory, for the Excel export and a small archive */
export async function writeZip(entries: readonly (ZipEntry | LazyZipEntry)[]): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  await writeZipTo(entries, async (chunk) => {
    parts.push(chunk);
  });
  return parts.length === 1 && parts[0] ? parts[0] : concatBytes(parts);
}

/** The ZIP file of the entries as a Blob: the parts are copied once, into the Blob, and not joined in memory first */
export async function zipBlob(entries: readonly (ZipEntry | LazyZipEntry)[], type: string): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  await writeZipTo(entries, async (chunk) => {
    parts.push(chunk);
  });
  return new Blob(parts, { type });
}
