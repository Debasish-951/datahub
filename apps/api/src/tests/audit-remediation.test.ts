import test from "node:test";
import assert from "node:assert/strict";
import { resolveAccess, ungrantableScopes, hasPermission, API_SCOPE_ALL } from "../modules/auth/rbac";
import { ruleAllows } from "../core/middleware/authorize";
import { assertSelectOnly, parseSqlConnectionHost } from "../modules/integration/connectors.service";
import { isPrivateAddress, checkOutboundUrl } from "../core/outbound-url";
import { checkJsonStructure } from "../core/validation";
import { encryptSecret, decryptSecret } from "../core/secret-box";
import { normalise } from "../modules/ingest/ingest.routes";

test("F-001: Engineer cannot grant or manage * super-keys", () => {
  const engineer = resolveAccess("engineer", {});
  assert.deepEqual(engineer.apiScopes, ["ingest:write"]);
  assert.ok(ungrantableScopes(engineer, [API_SCOPE_ALL]).length > 0);
  assert.ok(ungrantableScopes(engineer, ["read:assets"]).length > 0);
  assert.deepEqual(ungrantableScopes(engineer, ["ingest:write"]), []);
});

test("F-002: Engineer cannot approve data changes, release holds, or delete retention policies", () => {
  const engineer = resolveAccess("engineer", {});
  const admin = resolveAccess("admin", {});

  assert.equal(hasPermission(engineer, "approve_data_changes"), false);
  assert.equal(hasPermission(admin, "approve_data_changes"), true);

  assert.equal(ruleAllows(engineer, "POST", "/system/holds/00000000-0000-0000-0000-000000000001/release"), false);
  assert.equal(ruleAllows(engineer, "POST", "/system/changes/00000000-0000-0000-0000-000000000001/approve"), false);
  assert.equal(ruleAllows(engineer, "DELETE", "/system/retention/00000000-0000-0000-0000-000000000001"), false);

  assert.equal(ruleAllows(admin, "POST", "/system/holds/00000000-0000-0000-0000-000000000001/release"), true);
  assert.equal(ruleAllows(admin, "POST", "/system/changes/00000000-0000-0000-0000-000000000001/approve"), true);
  assert.equal(ruleAllows(admin, "DELETE", "/system/retention/00000000-0000-0000-0000-000000000001"), true);
});

test("F-009: SQL connector rejects ?host= overrides, unix sockets, and writable CTEs", () => {
  assert.equal(parseSqlConnectionHost("postgresql://user:pass@10.0.1.5:5432/plant"), "10.0.1.5");
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@8.8.8.8:5432/db?host=127.0.0.1"));
  assert.throws(() => parseSqlConnectionHost("postgres://u:p@8.8.8.8:5432/db?hostaddr=127.0.0.1"));
  assert.throws(() => parseSqlConnectionHost("postgres:///db?host=/var/run/postgresql"));
  assert.throws(() => parseSqlConnectionHost("mysql://u:p@10.0.0.5:3306/db"));

  assert.doesNotThrow(() => assertSelectOnly("SELECT id, value FROM readings WHERE ts > $1"));
  assert.doesNotThrow(() => assertSelectOnly("WITH latest AS (SELECT * FROM readings) SELECT * FROM latest"));
  assert.throws(() => assertSelectOnly("WITH d AS (DELETE FROM readings RETURNING *) SELECT * FROM d"));
  assert.throws(() => assertSelectOnly("SELECT * INTO tmp FROM readings"));
  assert.throws(() => assertSelectOnly("SELECT 1; DROP TABLE readings"));
});

test("F-016: requestGuard allows 3D plant twin scenes up to 40,000 keys", () => {
  const bigScene: Record<string, number> = {};
  for (let i = 0; i < 25_000; i++) bigScene[`k${i}`] = i;
  assert.deepEqual(checkJsonStructure(bigScene, { maxKeys: 40_000, maxArrayLength: 20_000, maxDepth: 20, maxStringLength: 100_000 }), { ok: true });
});

test("F-025: secret-box validates tampered tag/IV lengths safely", () => {
  const malformed = "enc:v1:1:short:short:ct";
  assert.equal(decryptSecret(malformed, "test.context"), malformed.startsWith("enc:v1:") ? null : malformed);
  // Plaintext fallback in non-encrypted test mode or encrypted envelope round-trip
  const out = encryptSecret("hello", "test.ctx");
  assert.equal(decryptSecret(out, "test.ctx"), "hello");
});

test("F-030: outbound-url blocks benchmarking (198.18.0.0/15) and multicast/reserved (>=224.0.0.0)", () => {
  assert.equal(isPrivateAddress("198.18.0.1"), true);
  assert.equal(isPrivateAddress("198.19.255.254"), true);
  assert.equal(isPrivateAddress("224.0.0.1"), true);
  assert.equal(isPrivateAddress("240.0.0.1"), true);
  assert.equal(checkOutboundUrl("http://198.18.0.1/hook").ok, false);
});

test("ingest normalise() deep-flattens nested objects inside metrics and data envelopes", () => {
  const m = normalise({
    deviceId: "pump",
    timestampUnix: 1797492253641,
    metrics: {
      motor_voltage: 415,
      vibration: { overall_velocity: 3.03, axial: 2.76 },
    },
  });
  assert.ok(m);
  assert.equal(m.payloadFormat, "nested-metrics");
  assert.equal(m.metrics["motor_voltage"], 415);
  assert.equal(m.metrics["vibration.overall_velocity"], 3.03);
  assert.equal(m.metrics["vibration.axial"], 2.76);

  const d = normalise({
    deviceId: "pump",
    data: { motor_power: 11.4, bearings: { drive_end: { temp: 62.1 } } },
  });
  assert.ok(d);
  assert.equal(d.payloadFormat, "nested-data");
  assert.equal(d.metrics["motor_power"], 11.4);
  assert.equal(d.metrics["bearings.drive_end.temp"], 62.1);
});
