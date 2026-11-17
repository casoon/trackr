import type { SaltProvider } from "../types.js";

/**
 * Salt provider that keeps salts in memory: a new random salt per site and UTC day,
 * dropped once the day is over. Fits a single long-running server; after a restart the
 * day's sessions start anew. Several instances (serverless, Workers) need a shared
 * provider, e.g. the database (`@casoon/trackr-store`).
 */
export function memorySalt(): SaltProvider {
  const salts = new Map<string, string>();
  return async (siteId, day) => {
    for (const key of salts.keys()) {
      if (!key.endsWith(`|${day}`)) salts.delete(key);
    }
    const key = `${siteId}|${day}`;
    let salt = salts.get(key);
    if (!salt) {
      salt = randomSalt();
      salts.set(key, salt);
    }
    return salt;
  };
}

/** 32 random bytes as hex. */
export function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
