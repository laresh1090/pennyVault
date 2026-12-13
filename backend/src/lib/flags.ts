import { db } from '../db';

const cache = new Map<string, { value: boolean; at: number }>();
const CACHE_MS = 60_000;

/** Is a feature switched on? Cached for 1 minute. Unknown flags use `fallback`. */
export async function flag(key: string, fallback = false): Promise<boolean> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const row = await db.featureFlag.findUnique({ where: { key } });
  const value = row ? row.enabled : fallback;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export function clearFlagCache(): void {
  cache.clear();
}
