import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { ZipWriter, sanitizeZipEntryName } from "../modules/data-ops/zip-writer";
import { isTransientIngestError } from "../modules/brokers/mqtt.service";
import { parseClock, isBlankReading } from "../modules/ingest/ingest.routes";
import { parseBound } from "../modules/data-ops/partitions.service";

test("QA-MED-15: sanitizeZipEntryName rejects drive letters, control chars, traversal", () => {
  assert.throws(() => sanitizeZipEntryName("C:/windows/win.ini"));
  assert.throws(() => sanitizeZipEntryName("bad\nname.json"));
  assert.throws(() => sanitizeZipEntryName("../escape.json"));
  assert.equal(sanitizeZipEntryName("telemetry_raw.jsonl.gz"), "telemetry_raw.jsonl.gz");
});

test("QA-HIGH-18: ZipWriter.addStream produces valid streaming PKZIP and rejects duplicate entries", async () => {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  pass.on("data", (c: Buffer) => chunks.push(c));
  const zip = new ZipWriter(pass);

  await zip.addStream("streamed.txt", Readable.from(["hello ", "streaming ", "world\n"]));
  await zip.addStream("stored.bin", Readable.from([Buffer.from([1, 2, 3, 4])]), { store: true });
  await assert.rejects(() => zip.addBuffer("streamed.txt", Buffer.from("dup")), /Duplicate zip entry/);
  await zip.finalize();
  pass.end();

  const dir = mkdtempSync(path.join(os.tmpdir(), "datahub-zip-stream-"));
  try {
    const file = path.join(dir, "stream.zip");
    writeFileSync(file, Buffer.concat(chunks));
    const out = execFileSync("unzip", ["-t", file], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QA-CRIT-02: isTransientIngestError classifies transient DB errors vs permanent SyntaxError", () => {
  assert.equal(isTransientIngestError(new SyntaxError("bad json")), false);
  assert.equal(isTransientIngestError(Object.assign(new Error("deadlock"), { code: "40P01" })), true);
  assert.equal(isTransientIngestError(Object.assign(new Error("too many connections"), { code: "53300" })), true);
  assert.equal(isTransientIngestError(new Error("Connection terminated unexpectedly")), true);
  assert.equal(isTransientIngestError(new Error("invalid input syntax")), false);
});

test("QA-HIGH-13: parseClock enforces UTC for naive ISO strings, min year 2000, and future ceiling", () => {
  const naive = parseClock("2026-12-23 15:29:19.424");
  assert.ok(naive);
  assert.equal(naive.toISOString(), "2026-12-23T15:29:19.424Z");
  assert.equal(parseClock(0), undefined);
  assert.equal(parseClock("1970-01-01T00:00:00Z"), undefined);
  assert.equal(parseClock(Date.now() + 60 * 60 * 1000), undefined);
  assert.equal(parseClock("2026-12-23 15:29:19.424-05.5:30"), undefined);
});

test("QA-MED-10: isBlankReading flags null, NaN, Infinity, and sentinel strings as bad quality", () => {
  assert.equal(isBlankReading(null), true);
  assert.equal(isBlankReading(undefined), true);
  assert.equal(isBlankReading(NaN), true);
  assert.equal(isBlankReading(Infinity), true);
  assert.equal(isBlankReading("NaN"), true);
  assert.equal(isBlankReading("Infinity"), true);
  assert.equal(isBlankReading("-Infinity"), true);
  assert.equal(isBlankReading(""), true);
  assert.equal(isBlankReading(0), false);
  assert.equal(isBlankReading(42.5), false);
});

test("QA-MED-27: parseBound fails closed on Invalid Date strings", () => {
  const bad = parseBound("FOR VALUES FROM ('not-a-date') TO ('also-bad')");
  assert.equal(bad.from, null);
  assert.equal(bad.to, null);
  const good = parseBound("FOR VALUES FROM ('2026-08-01 00:00:00+00') TO ('2026-09-01 00:00:00+00')");
  assert.equal(good.from?.toISOString(), "2026-08-01T00:00:00.000Z");
  assert.equal(good.to?.toISOString(), "2026-09-01T00:00:00.000Z");
});

test("QA-MED-01 & QA-LOW-01: validation.ts blocks backslash URLs, caps data URIs, and checks control chars", async () => {
  const webValUrl = pathToFileURL(path.resolve(import.meta.dirname, "../../../web/src/lib/validation.ts")).href;
  const { isSafeImageUrl, safeHref, validateUrl, readFieldErrors, describeApiError } = await import(webValUrl) as {
    isSafeImageUrl: (v: string) => boolean;
    safeHref: (v: string | null | undefined) => string | undefined;
    validateUrl: (v: string) => string | null;
    readFieldErrors: (r: Response) => Promise<Record<string, string> | null>;
    describeApiError: (r: Response) => Promise<{ fields: Record<string, string> | null }>;
  };
  const prevWin = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { location: { origin: "https://app.example.com" } };
  try {
    assert.equal(isSafeImageUrl("/\\evil.com"), false);
    assert.equal(isSafeImageUrl("//evil.com"), false);
    assert.equal(isSafeImageUrl("/brand-assets/logo-login.png"), true);
    assert.equal(isSafeImageUrl("data:image/png;base64," + "A".repeat(600_000)), false);
    assert.equal(safeHref("/\\evil.com"), undefined);
    assert.equal(safeHref("javascript:alert(1)"), undefined);
    assert.equal(safeHref("/assets"), "https://app.example.com/assets");
    assert.ok(validateUrl("https://a.com/x\u0007y") !== null);

    const payload = JSON.stringify({
      errors: [
        { field: "constructor", message: "first" },
        { field: "name", message: "err1" },
        { field: "name", message: "err2" },
      ],
    });
    const r1 = await readFieldErrors(new Response(payload, { status: 400, headers: { "content-type": "application/json" } }));
    const r2 = await describeApiError(new Response(payload, { status: 400, headers: { "content-type": "application/json" } }));
    assert.deepEqual(r1, { constructor: "first", name: "err1" });
    assert.deepEqual(r2.fields, { constructor: "first", name: "err1" });
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
  }
});
