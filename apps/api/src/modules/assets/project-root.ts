/**
 * Resolves an asset's root project ID (the ancestor row in `assets` where
 * `parent_id IS NULL`). Uses a short-TTL in-memory map with bounded negative
 * caching and single-entry patching to avoid full-table reloads and thundering
 * herds on high-frequency ingest.
 */
import { pool } from "@workspace/db";
import { logger } from "../../core/logger";

const CACHE_TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 15_000;
const MAX_NEGATIVE_KEYS = 2_000;

let cache: { at: number; parentById: Map<string, string | null> } | null = null;
let inflight: Promise<Map<string, string | null>> | null = null;
const negativeCache = new Map<string, number>();

async function loadParentMap(): Promise<Map<string, string | null>> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.parentById;
  if (inflight) return inflight;

  inflight = pool
    .query<{ id: string; parent_id: string | null }>(`SELECT id, parent_id FROM assets`)
    .then((r) => {
      const m = new Map<string, string | null>();
      for (const row of r.rows) m.set(row.id, row.parent_id);
      cache = { at: Date.now(), parentById: m };
      return m;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

function walkUp(assetId: string, parentById: Map<string, string | null>): string | null {
  if (!parentById.has(assetId)) return null;
  let cur = assetId;
  const seen = new Set<string>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = parentById.get(cur);
    if (!parent) return cur;
    if (!parentById.has(parent)) return null;
    cur = parent;
  }
  return null;
}

function rememberNegative(assetId: string): void {
  if (negativeCache.size >= MAX_NEGATIVE_KEYS) {
    const first = negativeCache.keys().next().value;
    if (first !== undefined) negativeCache.delete(first);
  }
  negativeCache.set(assetId, Date.now());
}

/** Clear the cached asset->parent map (called after hierarchy create/reparent/delete). */
export function invalidateProjectRootCache(): void {
  cache = null;
  negativeCache.clear();
}

/** Returns the shared cached parent map (or loads it) for reuse across ingest/scope checks. */
export async function getCachedAssetParentMap(): Promise<Map<string, string | null>> {
  return loadParentMap();
}

/** Returns the root project UUID for `assetId`, or `null` if unknown/orphaned. */
export async function resolveProjectId(assetId: string): Promise<string | null> {
  const map = await loadParentMap();
  const hit = walkUp(assetId, map);
  if (hit) return hit;

  const negAt = negativeCache.get(assetId);
  if (negAt && Date.now() - negAt < NEGATIVE_TTL_MS) return null;

  // Targeted recursive lookup on cache miss (newly created or reparented asset).
  try {
    const r = await pool.query<{ id: string; parent_id: string | null }>(
      `WITH RECURSIVE anc AS (
         SELECT id, parent_id, ARRAY[id] AS path FROM assets WHERE id = $1
         UNION ALL
         SELECT a.id, a.parent_id, anc.path || a.id
         FROM assets a JOIN anc ON a.id = anc.parent_id
         WHERE NOT a.id = ANY(anc.path)
       )
       SELECT id, parent_id FROM anc`,
      [assetId],
    );
    if (r.rows.length === 0) {
      rememberNegative(assetId);
      return null;
    }
    // Patch discovered chain directly into the live map (avoids wiping the whole cache).
    if (cache) {
      for (const row of r.rows) cache.parentById.set(row.id, row.parent_id);
    }
    negativeCache.delete(assetId);
    return r.rows.find((row) => !row.parent_id)?.id ?? null;
  } catch (err) {
    logger.warn({ err, assetId }, "resolveProjectId recursive lookup failed");
    return null;
  }
}
