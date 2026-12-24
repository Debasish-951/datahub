/**
 * Minimal, zero-dependency PKZIP writer using Node's built-in `node:zlib`.
 * Supports DEFLATE (method 8) for compressible text/JSON entries and STORE
 * (method 0) for already-compressed `.gz` entries. Rejects unsafe entry paths
 * to prevent zip-slip vulnerabilities.
 */
import { crc32, deflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { Writable } from "node:stream";
import { once } from "node:events";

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
  const year = Math.max(1980, d.getUTCFullYear());
  const dosDate = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  return { dosTime, dosDate };
}

export function sanitizeZipEntryName(name: string): string {
  const clean = name.replace(/\\/g, "/").trim();
  if (
    !clean ||
    clean.startsWith("/") ||
    clean.includes("\0") ||
    clean.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Error(`Unsafe zip entry name: ${name}`);
  }
  return clean;
}

export class ZipWriter {
  private readonly out: Writable;
  private readonly entries: CentralEntry[] = [];
  private offset = 0;

  constructor(out: Writable) {
    this.out = out;
  }

  private async writeChunk(buf: Buffer): Promise<void> {
    if (!this.out.write(buf)) {
      await once(this.out, "drain");
    }
    this.offset += buf.length;
  }

  async addBuffer(name: string, raw: Buffer, opts: { store?: boolean; mtime?: Date } = {}): Promise<AddedEntryMeta> {
    const safeName = sanitizeZipEntryName(name);
    const nameBuf = Buffer.from(safeName, "utf8");
    const uncompressedSize = raw.length;
    const crc = crc32(raw) >>> 0;
    const useStore = !!opts.store || uncompressedSize === 0;
    const payload = useStore ? raw : deflateRawSync(raw, { level: 6 });
    const method = useStore ? 0 : 8;
    const { dosTime, dosDate } = toDosDateTime(opts.mtime ?? new Date());
    const localHeaderOffset = this.offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header signature
    header.writeUInt16LE(20, 4);         // version needed to extract (2.0)
    header.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt32LE(uncompressedSize, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);         // extra field length

    await this.writeChunk(header);
    await this.writeChunk(nameBuf);
    await this.writeChunk(payload);

    this.entries.push({
      nameBuf,
      method,
      crc,
      compressedSize: payload.length,
      uncompressedSize,
      localHeaderOffset,
      dosTime,
      dosDate,
    });

    return {
      file: safeName,
      bytes: uncompressedSize,
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }

  async finalize(): Promise<void> {
    const centralDirOffset = this.offset;
    for (const e of this.entries) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0); // central file header signature
      cd.writeUInt16LE(20, 4);         // version made by
      cd.writeUInt16LE(20, 6);         // version needed to extract
      cd.writeUInt16LE(0x0800, 8);     // UTF-8 filename flag
      cd.writeUInt16LE(e.method, 10);
      cd.writeUInt16LE(e.dosTime, 12);
      cd.writeUInt16LE(e.dosDate, 14);
      cd.writeUInt32LE(e.crc, 16);
      cd.writeUInt32LE(e.compressedSize, 20);
      cd.writeUInt32LE(e.uncompressedSize, 24);
      cd.writeUInt16LE(e.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);         // extra length
      cd.writeUInt16LE(0, 32);         // comment length
      cd.writeUInt16LE(0, 34);         // disk number start
      cd.writeUInt16LE(0, 36);         // internal attrs
      cd.writeUInt32LE(0, 38);         // external attrs
      cd.writeUInt32LE(e.localHeaderOffset, 42);
      await this.writeChunk(cd);
      await this.writeChunk(e.nameBuf);
    }

    const centralDirSize = this.offset - centralDirOffset;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); // end of central dir signature
    eocd.writeUInt16LE(0, 4);          // disk number
    eocd.writeUInt16LE(0, 6);          // central dir disk
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(centralDirOffset, 16);
    eocd.writeUInt16LE(0, 20);         // comment length
    await this.writeChunk(eocd);
  }
}
