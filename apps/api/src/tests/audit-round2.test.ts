import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveAccess } from "../modules/auth/rbac";
import { ruleAllows } from "../core/middleware/authorize";
import {
  assertConnectorHost,
  assertSelectOnly,
  parseSqlConnectionHost,
} from "../modules/integration/connectors.service";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

test("R2-001: SQL connector blocks local file-reading query parameters and percent-encoded unix hosts", () => {
  assert.equal(parseSqlConnectionHost("postgresql://user:pass@10.0.1.5:5432/plant?sslmode=require"), "10.0.1.5");
  assert.equal(parseSqlConnectionHost("postgres://user:pass@[2001:db8::10]:5432/plant"), "2001:db8::10");
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?sslkey=/etc/passwd"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?sslcert=/etc/passwd"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?sslrootcert=/etc/passwd"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?passfile=/etc/shadow"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?service=evil"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@10.0.1.5:5432/db?options=-c%20log_statement=all"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@%2fvar%2frun%2fpostgresql:5432/db"));
});

test("R2-002: assertConnectorHost blocks IPv6-mapped hex, link-local, NAT64, unspecified, and bracketed loopback", async () => {
  const blocked = [
    "127.0.0.1",
    "127.1.2.3",
    "0.0.0.0",
    "0.1.2.3",
    "169.254.169.254",
    "::1",
    "[::1]",
    "0:0:0:0:0:0:0:1",
    "0:0:0:0:0:0:0:0",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::ffff:0:0",
    "0:0:0:0:0:ffff:7f00:1",
    "fe80::1",
    "fe90::1",
    "febf::1",
    "64:ff9b::127.0.0.1",
  ];
  for (const host of blocked) {
    await assert.rejects(() => assertConnectorHost(host), `Expected ${host} to be blocked`);
  }
  const ok = await assertConnectorHost("10.0.1.25");
  assert.equal(ok.address, "10.0.1.25");
  assert.equal(ok.family, 4);
});

test("R2-003: assertSelectOnly strips comments and dollar-quotes and blocks dangerous PG functions", () => {
  assert.doesNotThrow(() => assertSelectOnly("SELECT ts, value FROM readings WHERE ts > $1"));
  assert.doesNotThrow(() => assertSelectOnly("SELECT 'delete from t' AS note, value FROM readings"));
  assert.doesNotThrow(() => assertSelectOnly("SELECT /* comment */ value FROM readings"));
  assert.throws(() => assertSelectOnly("SELECT $$safe$$; DROP TABLE readings"));
  assert.throws(() => assertSelectOnly("WITH x AS (DELETE FROM readings RETURNING *) SELECT * FROM x"));
  assert.throws(() => assertSelectOnly("SELECT pg_read_file('/etc/passwd')"));
  assert.throws(() => assertSelectOnly("SELECT pg_sleep(60)"));
  assert.throws(() => assertSelectOnly("SELECT * FROM dblink('host=127.0.0.1', 'SELECT 1') AS t(a int)"));
});

test("R2-004: RBAC denies viewer and operator mutations on operations routes", () => {
  const viewer = resolveAccess("viewer", {});
  const operator = resolveAccess("operator", {});
  const admin = resolveAccess("admin", {});
  const id = "00000000-0000-0000-0000-000000000001";

  for (const role of [viewer, operator]) {
    assert.equal(ruleAllows(role, "POST", "/shift-notes"), false);
    assert.equal(ruleAllows(role, "DELETE", `/shift-notes/${id}`), false);
    assert.equal(ruleAllows(role, "POST", "/work-orders"), false);
    assert.equal(ruleAllows(role, "PUT", `/work-orders/${id}`), false);
    assert.equal(ruleAllows(role, "DELETE", `/work-orders/${id}`), false);
    assert.equal(ruleAllows(role, "POST", "/report-schedules"), false);
    assert.equal(ruleAllows(role, "DELETE", `/report-schedules/${id}`), false);
  }
  assert.equal(ruleAllows(admin, "POST", "/shift-notes"), true);
  assert.equal(ruleAllows(admin, "POST", "/work-orders"), true);
  assert.equal(ruleAllows(admin, "POST", "/report-schedules"), true);
  assert.equal(ruleAllows(admin, "DELETE", `/report-schedules/${id}`), true);
});

test("R2-005: operations.routes.ts and mcp/server.ts do not use broken Drizzle ANY(${array}::uuid[]) casts", () => {
  const ops = fs.readFileSync(path.join(REPO_ROOT, "apps/api/src/modules/operations/operations.routes.ts"), "utf8");
  const mcp = fs.readFileSync(path.join(REPO_ROOT, "apps/api/src/mcp/server.ts"), "utf8");
  assert.equal(/ANY\(\$\{[^}]+\}::uuid\[\]\)/.test(ops), false);
  assert.equal(/ANY\(\$\{[^}]+\}::uuid\[\]\)/.test(mcp), false);
});

test("R2-006: MCP server fails fast on invalid MCP_ALLOWED_PROJECTS instead of failing open", () => {
  const script = path.join(REPO_ROOT, "apps/api/src/mcp/server.ts");
  const res = spawnSync(process.execPath, ["--import", "tsx", script], {
    env: {
      ...process.env,
      DATABASE_URL: "postgres://placeholder@127.0.0.1:1/test",
      MCP_ALLOWED_PROJECTS: "not-a-valid-uuid",
    },
    timeout: 10_000,
    encoding: "utf8",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Invalid MCP_ALLOWED_PROJECTS/i);
});

test("R2-007: Frontend security invariants stay enforced in DataCollectorPanel, AutoBuildDialog, and FloorPlan", () => {
  const collector = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/modules/integrations/DataCollectorPanel.tsx"), "utf8");
  const autoBuild = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/modules/visualization/dashboards/AutoBuildDialog.tsx"), "utf8");
  const proStatus = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/modules/visualization/dashboards/pro/status.tsx"), "utf8");
  const proIndex = fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/modules/visualization/dashboards/pro/index.tsx"), "utf8");

  assert.match(collector, /referrerPolicy="no-referrer"/);
  assert.match(collector, /parsed\.origin === window\.location\.origin/);
  assert.equal(collector.includes("/Users/deb/"), false);
  assert.match(autoBuild, /canAction\("manage_alarms", "alarms", "write"\)/);
  assert.match(proStatus, /isSafeImageUrl\(rawUrl\)/);
  assert.match(proIndex, /Object\.prototype\.hasOwnProperty\.call\(RENDERERS, props\.type\)/);
});
