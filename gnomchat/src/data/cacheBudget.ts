// Below Android's per-row CursorWindow limit even with multibyte UTF-8.
// This is disposable offline data, never the auth session or Matrix keys.
export const CACHE_CHAR_LIMIT = 256 * 1024;

// Stop before making a huge copy of an inline image, transcript, or response.
// The final length check also covers JSON escaping and punctuation.
export function boundedJson(value: unknown, limit = CACHE_CHAR_LIMIT): string | undefined {
  if (limit < 1) return undefined;
  let remaining = limit;
  const overBudget = {};
  try {
    const json = JSON.stringify(value, (key, entry: unknown) => {
      remaining -= key.length + 1 + (typeof entry === 'string' ? entry.length : 0);
      if (remaining < 0) throw overBudget;
      return entry;
    });
    return json && json.length <= limit ? json : undefined;
  } catch (error) {
    if (error !== overBudget && !(error instanceof TypeError) && !(error instanceof RangeError)) throw error;
    return undefined;
  }
}

// Keep newer small entries first. One large response must not wipe out all
// other offline data. Build the output from strings already measured.
export function snapshotWithQueries<T extends { state: { dataUpdatedAt: number } }>(
  envelope: string,
  queries: readonly T[],
  limit = CACHE_CHAR_LIMIT,
) {
  const serialized: string[] = [];
  let remaining = limit - envelope.length;
  for (const query of [...queries].sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)) {
    if (remaining < 2) break;
    const entry = boundedJson(query, remaining - 1);
    if (!entry) continue;
    serialized.push(entry);
    remaining -= entry.length + 1;
  }
  return serialized.join(',');
}

export function removeLegacyCache(
  storage: { removeItem: (key: string) => Promise<void> },
  key: string,
) {
  // Never call getItem on the old key; it may already contain a giant row.
  void storage.removeItem(key).catch(() => {});
}

// Retain room summaries and as many recent timelines as will fit without one
// oversized message preventing the rest of Matrix's offline cache from saving.
export function fitMatrixCache<Room, Timeline>(
  rooms: readonly Room[],
  timelines: Array<readonly [string, Timeline]>,
  limit = CACHE_CHAR_LIMIT,
) {
  const summary = { rooms: [] as Room[], timelines: {} as Record<string, Timeline> };
  let remaining = limit - JSON.stringify({ state: summary, version: 0 }).length;
  for (const room of rooms) {
    const encoded = boundedJson(room, remaining - 1);
    if (!encoded) continue;
    summary.rooms.push(room);
    remaining -= encoded.length + 1;
    if (remaining < 2) break;
  }
  const fitted: Array<readonly [string, Timeline]> = [];
  for (const entry of timelines) {
    if (remaining < 2) break;
    const encoded = boundedJson(entry, remaining);
    if (!encoded) continue;
    fitted.push(entry);
    remaining -= encoded.length;
  }
  return { ...summary, timelines: Object.fromEntries(fitted) };
}

type CacheStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

export function createBoundedCacheStorage<T>(storage: CacheStorage, legacyKey: string) {
  let cleaned = false;
  return {
    async getItem(name: string) {
      if (!cleaned) {
        cleaned = true;
        removeLegacyCache(storage, legacyKey);
      }
      try {
        const raw = await storage.getItem(name);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    async setItem(name: string, value: { state: T; version?: number }) {
      const serialized = boundedJson(value);
      if (serialized !== undefined) await storage.setItem(name, serialized).catch(() => {});
    },
    removeItem: (name: string) => storage.removeItem(name),
  };
}
