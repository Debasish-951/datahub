import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { ZipWriter, sanitizeZipEntryName } from "../modules/data-ops/zip-writer";
import { ruleAllows } from "../core/middleware/authorize";
import { resolveAccess } from "../modules/auth/rbac";

test("sanitizeZipEntryName rejects traversal and absolute paths", () => {
  assert.equal(sanitizeZipEntryName("assets.json"), "assets.json");
  assert.equal(sanitizeZipEntryName("telemetry/raw.jsonl.gz"), "telemetry/raw.jsonl.gz");
  assert.throws(() => sanitizeZipEntryName("../secret.txt"));
  assert.throws(() => sanitizeZipEntryName("/etc/passwd"));
  assert.throws(() => sanitizeZipEntryName("a//b.json"));
  assert.throws(() => sanitizeZipEntryName("a\\..\\b.json"));
  assert.throws(() => sanitizeZipEntryName(""));
});

test("ZipWriter builds a valid PKZIP archive readable by unzip", async () => {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  pass.on("data", (c: Buffer) => chunks.push(c));

  const zip = new ZipWriter(pass);
  const metaA = await zip.addBuffer("manifest.json", Buffer.from(JSON.stringify({ ok: true }), "utf8"));
  const metaB = await zip.addBuffer("nested/data.bin", Buffer.from([1, 2, 3, 4]), { store: true });
  await zip.finalize();
  pass.end();

  assert.equal(metaA.file, "manifest.json");
  assert.equal(metaA.bytes, 11);
  assert.equal(metaB.file, "nested/data.bin");
  assert.equal(metaB.bytes, 4);

  const buf = Buffer.concat(chunks);
  const dir = mkdtempSync(path.join(os.tmpdir(), "datahub-zip-test-"));
  try {
    const file = path.join(dir, "test.zip");
    writeFileSync(file, buf);
    const out = execFileSync("unzip", ["-t", file], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("authorize gates /system/projects and /system/projects/:id/backup behind manage_assets", () => {
  const viewer = resolveAccess("viewer", {});
  const operator = resolveAccess("operator", {});
  const admin = resolveAccess("admin", {});
  const id = "00000000-0000-0000-0000-000000000099";

  for (const role of [viewer, operator]) {
    assert.equal(ruleAllows(role, "GET", "/system/projects"), false);
    assert.equal(ruleAllows(role, "GET", `/system/projects/${id}/backup`), false);
  }
  assert.equal(ruleAllows(admin, "GET", "/system/projects"), true);
  assert.equal(ruleAllows(admin, "GET", `/system/projects/${id}/backup`), true);
});
