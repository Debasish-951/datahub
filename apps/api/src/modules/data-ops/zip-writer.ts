/**
 * Zero-dependency PKZIP writer using Node's built-in `node:zlib`.
 * Supports:
 *  - DEFLATE (method 8) and STORE (method 0) via `addBuffer()`
 *  - Streaming entries via `addStream()` with data descriptor bit (0x0008)
 *  - Strict zip-slip, drive-letter, control-char, duplicate-name & 32-bit bounds checks
 *  - Close-safe drain waiting (never hangs on premature client disconnect)
 */
import { crc32, createDeflateRaw, deflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { once } from "node:events";

const MAX_UINT32 = 0xffff_ffff;
const MAX_UINT16 = 0xffff;

interface CentralEntry {
  nameBuf: Buffer;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dosTime: number;
  dosDate: number;
}

export interface AddedEntryMeta {
  file: string;
  bytes: number;
  sha256: string;
}

function toDosDateTime(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  const dosDate = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  return { dosTime, dosDate };
}

export function sanitizeZipEntryName(name: string): string {
  const clean = name.replace(/\\/g, "/").trim();
  if (
    !clean ||
    clean.startsWith("/") ||
    /^[a-zA-Z]:/.test(clean) ||
    /[\x00-\x1f]/.test(clean) ||
    clean.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Error(`Unsafe zip entry name: ${name}`);
  }
  return clean;
}

export class ZipWriter {
  private readonly out: Writable;
  private readonly entries: CentralEntry[] = [];
  private readonly seenNames = new Set<string>();
  private offset = 0;

  constructor(out: Writable) {
    this.out = out;
  }

  private assertUnique(safeName: string): void {
    if (this.seenNames.has(safeName)) {
      throw new Error(`Duplicate zip entry name: ${safeName}`);
    }
    if (this.entries.length >= MAX_UINT16) {
      throw new Error("ZIP entry limit exceeded (65,535 entries; ZIP64 required).");
    }
    this.seenNames.add(safeName);
  }

  private async writeChunk(buf: Buffer): Promise<void> {
    if (this.offset + buf.length > MAX_UINT32) {
      throw new Error("ZIP archive exceeded 4 GiB limit (ZIP64 required).");
    }
    if (this.out.destroyed) {
      throw new Error("Output stream closed before ZIP completed.");
    }
    if (!this.out.write(buf)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => { cleanup(); resolve(); };
        const onClose = () => { cleanup(); reject(new Error("Output stream closed during backpressure.")); };
        const onError = (err: Error) => { cleanup(); reject(err); };
        const cleanup = () => {
          this.out.off("drain", onDrain);
          this.out.off("close", onClose);
          this.out.off("error", onError);
        };
        this.out.once("drain", onDrain);
        this.out.once("close", onClose);
        this.out.once("error", onError);
      });
    }
    this.offset += buf.length;
  }

  async addBuffer(name: string, raw: Buffer, opts: { store?: boolean; mtime?: Date } = {}): Promise<AddedEntryMeta> {
    const safeName = sanitizeZipEntryName(name);
    this.assertUnique(safeName);
    const nameBuf = Buffer.from(safeName, "utf8");
    if (nameBuf.length > MAX_UINT16) throw new Error(`ZIP filename too long: ${safeName}`);
    const uncompressedSize = raw.length;
    if (uncompressedSize > MAX_UINT32) throw new Error(`ZIP entry exceeds 4 GiB limit: ${safeName}`);

    const crc = crc32(raw) >>> 0;
    const useStore = !!opts.store || uncompressedSize === 0;
    const payload = useStore ? raw : deflateRawSync(raw, { level: 6 });
    const method = useStore ? 0 : 8;
    const { dosTime, dosDate } = toDosDateTime(opts.mtime ?? new Date());
    const localHeaderOffset = this.offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt32LE(uncompressedSize, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);

    await this.writeChunk(header);
    await this.writeChunk(nameBuf);
    await this.writeChunk(payload);

    this.entries.push({ nameBuf, method, crc, compressedSize: payload.length, uncompressedSize, localHeaderOffset, dosTime, dosDate });
    return {
      file: safeName,
      bytes: uncompressedSize,
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }

  /** Stream a Readable directly into the ZIP using a trailing data descriptor (no full RAM buffering). */
  async addStream(name: string, src: Readable, opts: { store?: boolean; mtime?: Date } = {}): Promise<AddedEntryMeta> {
    const safeName = sanitizeZipEntryName(name);
    this.assertUnique(safeName);
    const nameBuf = Buffer.from(safeName, "utf8");
    if (nameBuf.length > MAX_UINT16) throw new Error(`ZIP filename too long: ${safeName}`);

    const useStore = !!opts.store;
    const method = useStore ? 0 : 8;
    const { dosTime, dosDate } = toDosDateTime(opts.mtime ?? new Date());
    const localHeaderOffset = this.offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0808, 6); // UTF-8 filename + data descriptor (bit 3)
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(0, 14);
    header.writeUInt32LE(0, 18);
    header.writeUInt32LE(0, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);

    await this.writeChunk(header);
    await this.writeChunk(nameBuf);

    let crcVal = 0;
    let uncompressedSize = 0;
    let compressedSize = 0;
    const sha = createHash("sha256");

    if (useStore) {
      for await (const chunk of src) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        crcVal = crc32(buf, crcVal) >>> 0;
        sha.update(buf);
        uncompressedSize += buf.length;
        compressedSize += buf.length;
        if (uncompressedSize > MAX_UINT32) throw new Error(`ZIP entry exceeds 4 GiB limit: ${safeName}`);
        await this.writeChunk(buf);
      }
    } else {
      const deflater = createDeflateRaw({ level: 6 });
      const writeDeflated = async () => {
        for await (const chunk of deflater) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          compressedSize += buf.length;
          if (compressedSize > MAX_UINT32) throw new Error(`ZIP entry exceeds 4 GiB limit: ${safeName}`);
          await this.writeChunk(buf);
        }
      };
      const drainTask = writeDeflated();
      try {
        for await (const chunk of src) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          crcVal = crc32(buf, crcVal) >>> 0;
          sha.update(buf);
          uncompressedSize += buf.length;
          if (uncompressedSize > MAX_UINT32) throw new Error(`ZIP entry exceeds 4 GiB limit: ${safeName}`);
          if (!deflater.write(buf)) await once(deflater, "drain");
        }
        deflater.end();
        await drainTask;
      } catch (err) {
        deflater.destroy();
        await drainTask.catch(() => {});
        throw err;
      }
    }

    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0); // optional data descriptor signature
    desc.writeUInt32LE(crcVal, 4);
    desc.writeUInt32LE(compressedSize, 8);
    desc.writeUInt32LE(uncompressedSize, 12);
    await this.writeChunk(desc);

    this.entries.push({ nameBuf, method, crc: crcVal, compressedSize, uncompressedSize, localHeaderOffset, dosTime, dosDate });
    return {
      file: safeName,
      bytes: uncompressedSize,
      sha256: sha.digest("hex"),
    };
  }

  async finalize(): Promise<void> {
    const centralDirOffset = this.offset;
    for (const e of this.entries) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt16LE(e.method, 10);
      cd.writeUInt16LE(e.dosTime, 12);
      cd.writeUInt16LE(e.dosDate, 14);
      cd.writeUInt32LE(e.crc, 16);
      cd.writeUInt32LE(e.compressedSize, 20);
      cd.writeUInt32LE(e.uncompressedSize, 24);
      cd.writeUInt16LE(e.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0, 38);
      cd.writeUInt32LE(e.localHeaderOffset, 42);
      await this.writeChunk(cd);
      await this.writeChunk(e.nameBuf);
    }

    const centralDirSize = this.offset - centralDirOffset;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(centralDirOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await this.writeChunk(eocd);
  }
}
