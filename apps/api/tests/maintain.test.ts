import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { DEMO_SITE_ID, demoEnv, getTestDb } from "./setup";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 1, 12);

describe("Nightly cron on D1", () => {
  it("rolls raw events into daily totals and deletes them after the retention", async () => {
    await getTestDb()
      .prepare(
        "INSERT INTO events (site_id, type, url, ts, props, session_id) VALUES (?, 'pageview', '/', ?, '{}', 'aaaaaaaaaaaaaaaa')",
      )
      .bind(DEMO_SITE_ID, T0)
      .run();

    await worker.scheduled(
      { scheduledTime: T0 + 61 * DAY } as ScheduledController,
      demoEnv(),
    );

    const events = await getTestDb()
      .prepare("SELECT COUNT(*) AS n FROM events")
      .first<{ n: number }>();
    expect(events?.n).toBe(0);
    const total = await getTestDb()
      .prepare(
        "SELECT visitors, pageviews FROM daily_stats WHERE site_id = ? AND day = '2026-10-01' AND dimension = 'total'",
      )
      .bind(DEMO_SITE_ID)
      .first();
    expect(total).toEqual({ visitors: 1, pageviews: 1 });
  });
});
