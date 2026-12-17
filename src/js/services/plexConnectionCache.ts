// ======================================================================
// LAST WORKING PLEX SERVER CONNECTION CACHE
// ======================================================================

const STORAGE_KEY = 'chromatix-plex-last-conn-v1';
const MAX_ENTRIES = 16;

export interface CachedPlexConnection {
  uri: string;
  local: boolean;
  relay: boolean;
  updatedAt: number;
}

export interface PlexConnectionCandidate {
  uri: string;
  local?: boolean;
  relay?: boolean;
}

type ConnectionMap = Record<string, CachedPlexConnection>;

const isSecureUri = (uri: unknown): uri is string => typeof uri === 'string' && uri.startsWith('https://');

const readMap = (): ConnectionMap => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ConnectionMap) : {};
  } catch {
    return {};
  }
};

const writeMap = (map: ConnectionMap): void => {
  try {
    const entries = Object.entries(map);
    if (entries.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    // Bound stored servers so old server IDs never accumulate indefinitely.
    const trimmed =
      entries.length > MAX_ENTRIES
        ? Object.fromEntries(
            entries.sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_ENTRIES)
          )
        : map;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // localStorage unavailable or full — ignore
  }
};

/**
 * Look up the last known working HTTPS connection for a Plex server.
 * When `connections` is supplied, only returns the cached entry if it is still listed
 * in that server's connections (so tokens are never sent to a stale/foreign host).
 */
export const getLastConnection = (
  serverId?: string | null,
  connections?: PlexConnectionCandidate[] | null
): CachedPlexConnection | null => {
  if (!serverId) return null;
  const entry = readMap()[String(serverId)];
  if (!entry || !isSecureUri(entry.uri)) return null;
  if (Array.isArray(connections)) {
    const match = connections.find((c) => c?.uri === entry.uri);
    if (!match) return null;
    return {
      uri: entry.uri,
      local: Boolean(match.local),
      relay: Boolean(match.relay),
      updatedAt: entry.updatedAt || 0,
    };
  }
  return {
    uri: entry.uri,
    local: Boolean(entry.local),
    relay: Boolean(entry.relay),
    updatedAt: entry.updatedAt || 0,
  };
};

/**
 * Persist a working HTTPS connection for a Plex server.
 * Plain http:// URLs are intentionally never cached (HTTPS-first security guarantee).
 */
export const saveLastConnection = (
  serverId: string | null | undefined,
  uri: string | null | undefined,
  meta: { local?: boolean; relay?: boolean } = {}
): void => {
  if (!serverId || !isSecureUri(uri)) return;
  const map = readMap();
  map[String(serverId)] = {
    uri,
    local: Boolean(meta.local),
    relay: Boolean(meta.relay),
    updatedAt: Date.now(),
  };
  writeMap(map);
};

/** Remove cached connection for a specific server, or all servers when omitted (e.g. logout). */
export const clearLastConnection = (serverId?: string | null): void => {
  if (!serverId) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    return;
  }
  const map = readMap();
  if (String(serverId) in map) {
    delete map[String(serverId)];
    writeMap(map);
  }
};

/** Short human-readable classification for debug logs (never includes hostnames). */
export const describeConnectionKind = (meta: { local?: boolean; relay?: boolean } | null | undefined): string => {
  if (!meta) return 'unknown';
  if (meta.relay) return 'relay';
  return meta.local ? 'local' : 'remote';
};
