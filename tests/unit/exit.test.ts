import { describe, expect, it, vi } from 'vitest';
import { ARCHIVE_LIMITS, archiveTooLarge, exitArchive, isSafeArchivePath, type ArchiveFile } from '../../src/data/export/exit';
import { readZip, ZIP_LIMITS } from '../../src/data/import/zip';
import { centralRecord, crc32, writeZip, writeZipTo, type LazyZipEntry, type ZipEntry } from '../../src/data/export/zip';

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const file = (path: string, text: string): ArchiveFile => ({ path, size: enc(text).length, read: async () => enc(text) });
const bytesOf = async (entry: { data: Uint8Array } | { read: () => Promise<Uint8Array> }) => ('data' in entry ? entry.data : entry.read());

describe('exitArchive', () => {
  const folder = [file('company.json', '{"name":"Muster"}'), file('belege/2026/x.pdf', '%PDF-1.4')];
  const lists = [{ name: 'contacts', header: ['Name', 'Ort'], rows: [['Müller', 'Köln']] }];
  const readme = (skipped: readonly string[]) => (skipped.length ? `Lies mich. Ausgelassen: ${skipped.join(', ')}` : 'Lies mich');

  it('keeps the folder as it is, adds every list as a CSV file under listen/ and a readme', async () => {
    const { entries, skipped } = exitArchive(folder, lists, readme);
    expect(skipped).toEqual([]);
    expect(entries.map((e) => e.name)).toEqual(['company.json', 'belege/2026/x.pdf', 'listen/contacts.csv', 'LIESMICH.txt']);
    expect(dec(await bytesOf(entries[0]!))).toBe('{"name":"Muster"}');
    expect((await bytesOf(entries[2]!)).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect(dec(await bytesOf(entries[2]!))).toBe('Name;Ort\r\nMüller;Köln\r\n');
    expect(dec(await bytesOf(entries[3]!))).toBe('Lies mich');
  });

  it('reads back from the ZIP file with the same names and contents', async () => {
    const zip = await writeZip(exitArchive(folder, lists, readme).entries);
    const r = await readZip(zip);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...r.value.keys()]).toEqual(['company.json', 'belege/2026/x.pdf', 'listen/contacts.csv', 'LIESMICH.txt']);
    expect(dec(r.value.get('belege/2026/x.pdf')!)).toBe('%PDF-1.4');
  });

  it('leaves out a file whose name a ZIP tool could read as a path, and names it in the readme (#80)', async () => {
    const unsafe = ['belege/..\\..\\Startup\\x.bat', 'belege/C:x.pdf', 'belege/a\u0007b.pdf', 'belege/../x.pdf', 'belege/ x.pdf'];
    const { entries, skipped } = exitArchive([...folder, ...unsafe.map((p) => file(p, 'x'))], lists, readme);
    expect(skipped).toEqual(unsafe);
    expect(entries.map((e) => e.name)).toEqual(['company.json', 'belege/2026/x.pdf', 'listen/contacts.csv', 'LIESMICH.txt']);
    expect(dec(await bytesOf(entries[3]!))).toContain('belege/..\\..\\Startup\\x.bat');
    // and the archive reads back: the reader would refuse a file with an unsafe entry
    expect((await readZip(await writeZip(entries))).ok).toBe(true);
  });

  it('reads each file only while the archive is written, in order (#80)', async () => {
    const order: string[] = [];
    const lazy = (path: string): ArchiveFile => ({ path, size: 1, read: vi.fn(async () => (order.push(path), enc('x'))) });
    const { entries } = exitArchive([lazy('a.json'), lazy('b.json')], [], readme);
    expect(order).toEqual([]);
    await writeZip(entries);
    expect(order).toEqual(['a.json', 'b.json']);
  });

  it('is far below the limit of what the reader takes back', () => {
    expect(ZIP_LIMITS.entries).toBeGreaterThan(exitArchive(folder, lists, readme).entries.length);
  });
});

describe('isSafeArchivePath', () => {
  it('takes the paths of a company folder, and no path a ZIP tool could take as a separator, a drive or a step up', () => {
    for (const ok of ['company.json', 'belege/2026/1b4e28ba-2fa1-41d2-883f-0016d3cca427-Rechnung März.pdf', 'documents/issued/RE-2026-0001.pdf']) expect(isSafeArchivePath(ok), ok).toBe(true);
    for (const bad of ['', '/etc/x', 'a\\b', 'C:/x', 'a/../b', 'a//b', 'a/b:c', 'a/b?', 'a/ b', 'x'.repeat(256)]) expect(isSafeArchivePath(bad), bad).toBe(false);
  });
});

describe('archiveTooLarge', () => {
  it('a folder with more bytes than an archive made in the memory of the tab takes is refused before it is read; the number of files is no limit (#92)', () => {
    const many = (n: number, size: number): ArchiveFile[] => Array.from({ length: n }, (_, i) => ({ path: `f${i}`, size, read: async () => new Uint8Array() }));
    expect(archiveTooLarge(many(10, 1_000))).toBe(false);
    expect(archiveTooLarge(many(70_000, 1))).toBe(false);
    expect(archiveTooLarge(many(2, ARCHIVE_LIMITS.bytes / 2 + 1))).toBe(true);
  });
});

/** The CRC-32 bit by bit, as the ZIP format defines it: the reference for the fast one */
function crcReference(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** The central directory of a ZIP file: the end record, ZIP64 records when there are, and every entry's name, method and offset */
function centralDirectory(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  let count = view.getUint16(end + 10, true);
  let size = view.getUint32(end + 12, true);
  let start = view.getUint32(end + 16, true);
  const zip64 = end >= 20 && view.getUint32(end - 20, true) === 0x07064b50;
  if (zip64) {
    const record = Number(view.getBigUint64(end - 20 + 8, true));
    expect(view.getUint32(record, true)).toBe(0x06064b50);
    count = Number(view.getBigUint64(record + 32, true));
    size = Number(view.getBigUint64(record + 40, true));
    start = Number(view.getBigUint64(record + 48, true));
  }
  const entries: { name: string; method: number; offset: number }[] = [];
  for (let at = start; at < start + size; ) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    entries.push({ name: new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength)), method: view.getUint16(at + 10, true), offset: view.getUint32(at + 42, true) });
    at += 46 + nameLength + extra + comment;
  }
  return { count, zip64, entries, endCount: view.getUint16(end + 10, true) };
}

describe('the ZIP writer (#92)', () => {
  it('computes the CRC-32 of the ZIP format, for any length', () => {
    expect(crc32(enc('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    const bytes = Uint8Array.from({ length: 1_000 }, (_, i) => (i * 131 + 7) & 0xff);
    for (const n of [1, 7, 8, 9, 15, 16, 17, 100, 1_000]) expect(crc32(bytes.subarray(0, n)), String(n)).toBe(crcReference(bytes.subarray(0, n)));
    expect(crc32(bytes.subarray(1, 50))).toBe(crcReference(bytes.subarray(1, 50)));
  });

  it('computes the CRC-32 of 64 MB in well under a second (it was 37 MB per second)', () => {
    const big = new Uint8Array(64 * 1024 ** 2).fill(0x5a);
    const started = performance.now();
    crc32(big);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('stores files that are compressed already and tiny files, deflates the rest, and reads back the same bytes', async () => {
    const pdf = Uint8Array.from({ length: 4_000 }, (_, i) => (i * 7919) & 0xff);
    const json = enc(JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: i, name: 'Kunde GmbH', city: 'Berlin' }))));
    const entries: ZipEntry[] = [
      { name: 'belege/2026/x.pdf', data: pdf },
      { name: 'contacts/a.json', data: json },
      { name: 'contacts/b.json', data: enc('{}') },
    ];
    const zip = await writeZip(entries);
    expect(centralDirectory(zip).entries.map((e) => e.method)).toEqual([0, 8, 0]);
    const read = await readZip(zip);
    expect(read.ok && [...read.value.values()]).toEqual([pdf, json, enc('{}')]);
  });

  it('writes the same bytes for the same entries', async () => {
    const entries: ZipEntry[] = [{ name: 'a.json', data: enc('x'.repeat(2_000)) }];
    expect(await writeZip(entries)).toEqual(await writeZip(entries));
  });

  it('an archive of more than 65,534 entries gets the ZIP64 end records, with the right count', async () => {
    const entries: ZipEntry[] = Array.from({ length: 70_000 }, (_, i) => ({ name: `contacts/${i}.json`, data: enc('{}') }));
    const zip = await writeZip(entries);
    const dir = centralDirectory(zip);
    expect(dir.zip64).toBe(true);
    expect(dir.endCount).toBe(0xffff);
    expect(dir.count).toBe(70_000);
    expect(dir.entries).toHaveLength(70_000);
    expect(dir.entries.at(-1)?.name).toBe('contacts/69999.json');
  }, 30_000);

  it('a small archive has no ZIP64 records', async () => {
    const dir = centralDirectory(await writeZip([{ name: 'a.json', data: enc('{}') }]));
    expect(dir).toMatchObject({ zip64: false, count: 1, endCount: 1 });
  });

  it('an entry beyond 4 GiB in the archive has its offset in a ZIP64 field', () => {
    const at = 5 * 1024 ** 3;
    const record = centralRecord({ name: enc('a.pdf'), crc: 1, method: 0, size: 10, packedSize: 10 }, at);
    const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
    expect(view.getUint16(6, true)).toBe(45);
    expect(view.getUint32(42, true)).toBe(0xffffffff);
    expect(view.getUint16(30, true)).toBe(12);
    expect(view.getUint16(46 + 5, true)).toBe(0x0001);
    expect(view.getUint16(46 + 5 + 2, true)).toBe(8);
    expect(Number(view.getBigUint64(46 + 5 + 4, true))).toBe(at);
    expect(centralRecord({ name: enc('a.pdf'), crc: 1, method: 0, size: 10, packedSize: 10 }, 100).length).toBe(46 + 5);
  });

  it('streams the archive to a sink in chunks of about a megabyte, the same bytes as in memory', async () => {
    const big = (i: number): ZipEntry => ({ name: `belege/2026/${i}.pdf`, data: new Uint8Array(600_000).fill(i) });
    const entries = [big(1), big(2), big(3), { name: 'a.json', data: enc('{}') }];
    const chunks: Uint8Array[] = [];
    await writeZipTo(entries, async (chunk) => {
      chunks.push(chunk);
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThan(1_300_000);
    const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      joined.set(c, at);
      at += c.length;
    }
    expect(Buffer.from(joined).equals(Buffer.from(await writeZip(entries)))).toBe(true);
  });

  it('reads a few files ahead while it writes, never all of them at once', async () => {
    const stats = { inFlight: 0, peak: 0 };
    const lazy = (i: number): LazyZipEntry => ({
      name: `f${i}.json`,
      read: async () => {
        stats.peak = Math.max(stats.peak, ++stats.inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        stats.inFlight--;
        return enc(`{"i":${i}}`);
      },
    });
    const zip = await writeZip(Array.from({ length: 50 }, (_, i) => lazy(i)));
    expect(stats.peak).toBeGreaterThan(1);
    expect(stats.peak).toBeLessThanOrEqual(8);
    const read = await readZip(zip);
    expect(read.ok && [...read.value.keys()]).toEqual(Array.from({ length: 50 }, (_, i) => `f${i}.json`));
  });
});
