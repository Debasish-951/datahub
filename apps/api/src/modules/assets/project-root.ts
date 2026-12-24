/**
 * Resolves an asset's root project ID (the ancestor row in `assets` where
 * `parent_id IS NULL`). Uses a short-TTL in-memory map so high-frequency ingest
 * avoids walking the database tree on every reading.
 */
import { pool } from "@workspace/db";

const CACHE_TTL_MS = 30_000;

let cache: { at: number; parentById: Map<string, string | null> } | null = null;
let inflight: Promise<Map<string, string | null>> | null = null;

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

/** Clear the cached asset->parent map (useful in tests or after hierarchy edits). */
export function invalidateProjectRootCache(): void {
  cache = null;
}

/** Returns the root project UUID for `assetId`, or `null` if unknown/orphaned. */
export async function resolveProjectId(assetId: string): Promise<string | null> {
  const map = await loadParentMap();
  const hit = walkUp(assetId, map);
  if (hit) return hit;

  // Cache miss (newly created or reparented asset): refresh via targeted recursive lookup.
  try {
    const r = await pool.query<{ id: string }>(
      `WITH RECURSIVE anc AS (
         SELECT id, parent_id, ARRAY[id] AS path FROM assets WHERE id = $1
         UNION ALL
         SELECT a.id, a.parent_id, anc.path || a.id
         FROM assets a JOIN anc ON a.id = anc.parent_id
         WHERE NOT a.id = ANY(anc.path)
       )
       SELECT id FROM anc WHERE parent_id IS NULL LIMIT 1`,
      [assetId],
    );
    const rootId = r.rows[0]?.id ?? null;
    if (rootId) invalidateProjectRootCache();
    return rootId;
  } catch {
    return null;
  }
}
