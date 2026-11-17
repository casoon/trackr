import { createSessionId, getClientIp } from "@casoon/trackr/server";
import type { TrackrStore } from "@casoon/trackr-store";

/**
 * Daily session ID of the visitor behind `request`: salted hash from @casoon/trackr, with
 * the salt of the site and UTC day from the store. The IP is only hashed, never stored.
 * Requests forwarded by another server carry that server's IP, not the visitor's
 * (see todo 02, forwarding mode).
 */
export async function sessionIdFor(
  request: Request,
  store: TrackrStore,
  siteId: string,
): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  return createSessionId({
    ip: getClientIp(request) ?? "",
    ua: request.headers.get("user-agent") ?? "",
    salt: await store.salt(siteId, day),
    siteId,
  });
}
