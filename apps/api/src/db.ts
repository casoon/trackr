import type { EventWithSite, Site } from "@trackr/shared";
import type { DemoEnv } from "./demo";

export type Bindings = DemoEnv & {
  DB: D1Database;
};

export async function getSiteById(
  db: D1Database,
  siteId: string,
): Promise<Site | null> {
  return db
    .prepare("SELECT id, name, domain, created_at FROM sites WHERE id = ?")
    .bind(siteId)
    .first<Site>();
}

export async function insertEvent(db: D1Database, event: EventWithSite) {
  await db
    .prepare(
      `INSERT INTO events (site_id, type, name, url, referrer, props, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      event.site_id,
      event.type,
      event.name || null,
      event.url,
      event.referrer || null,
      JSON.stringify(event.props || {}),
      event.ts,
    )
    .run();
}
