import type { Kysely } from "kysely";
import { dayOf } from "./daily.js";
import type { Database } from "./schema.js";

// Advertising costs per campaign and day (campaign_costs), entered by the operator.
// They only enter the e-commerce report: cost, ROAS (revenue ÷ cost) and cost per order
// of a campaign, in the report currency. The campaign key is the UTM triple in lower case.

const TAB = "\t";

/** A cost entry as entered: the UTM triple of the campaign, a day and an amount. */
export interface CampaignCost {
  /** UTC day, YYYY-MM-DD */
  day: string;
  source: string;
  medium?: string;
  campaign?: string;
  currency: string;
  cost: number;
}

const key = (source: string, medium: string, campaign: string) =>
  [source, medium, campaign].map((v) => v.trim().toLowerCase()).join(TAB);

/** Replaces the entries of the same site, day, campaign and currency (D1: few rows per call). */
export async function setCosts(
  db: Kysely<Database>,
  siteId: string,
  rows: CampaignCost[],
): Promise<void> {
  for (const r of rows) {
    const [source, medium, campaign] = key(
      r.source,
      r.medium ?? "",
      r.campaign ?? "",
    ).split(TAB);
    await db
      .insertInto("campaign_costs")
      .values({
        site_id: siteId,
        day: r.day,
        source,
        medium,
        campaign,
        currency: r.currency.toUpperCase(),
        cost: r.cost,
      })
      .onConflict((oc) =>
        oc
          .columns([
            "site_id",
            "day",
            "source",
            "medium",
            "campaign",
            "currency",
          ])
          .doUpdateSet({ cost: r.cost }),
      )
      .execute();
  }
}

/** Deletes the entries of the UTC days `from` to `to` (inclusive). */
export async function deleteCosts(
  db: Kysely<Database>,
  siteId: string,
  from: string,
  to: string,
): Promise<number> {
  const res = await db
    .deleteFrom("campaign_costs")
    .where("site_id", "=", siteId)
    .where("day", ">=", from)
    .where("day", "<=", to)
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}

/** The entries of the days of `range`, summed per campaign and currency. */
export async function readCosts(
  db: Kysely<Database>,
  siteId: string,
  range: { from: number; to: number },
) {
  const rows = await db
    .selectFrom("campaign_costs")
    .select(["source", "medium", "campaign", "currency"])
    .select((eb) => eb.fn.sum<number>("cost").as("cost"))
    .where("site_id", "=", siteId)
    .where("day", ">=", dayOf(range.from))
    .where("day", "<=", dayOf(range.to))
    .groupBy(["source", "medium", "campaign", "currency"])
    .execute();
  return rows.map((r) => ({ ...r, cost: Number(r.cost) }));
}

type Campaign = {
  source: string;
  medium: string | null;
  campaign: string | null;
  sessions: number;
  orders: number;
  revenue: number;
  conversion_rate: number | null;
};

/**
 * Adds `cost`, `roas` and `cost_per_order` to the campaigns (matched by the UTM triple in
 * lower case, merged when only the case differs) and lists campaigns that have costs but no
 * visit or order. Costs in other currencies than the report's are only named.
 */
export function attachCosts(
  campaigns: Campaign[],
  costs: Awaited<ReturnType<typeof readCosts>>,
  currency: string,
) {
  const money = (n: number) => Math.round(n * 100) / 100;
  const spent = new Map<string, number>();
  const others = new Map<string, number>();
  for (const c of costs) {
    if (c.currency === currency) {
      const k = key(c.source, c.medium, c.campaign);
      spent.set(k, (spent.get(k) ?? 0) + c.cost);
    } else {
      others.set(c.currency, (others.get(c.currency) ?? 0) + c.cost);
    }
  }

  // Campaigns that differ only in case are one campaign
  const merged = new Map<string, Campaign>();
  for (const c of campaigns) {
    const k = key(c.source, c.medium ?? "", c.campaign ?? "");
    const m = merged.get(k);
    if (!m) {
      merged.set(k, { ...c });
      continue;
    }
    m.sessions += c.sessions;
    m.orders += c.orders;
    m.revenue += c.revenue;
    m.conversion_rate =
      m.sessions > 0
        ? Number(((m.orders / m.sessions) * 100).toFixed(2))
        : null;
  }
  for (const k of spent.keys()) {
    if (merged.has(k)) continue;
    const [source, medium, campaign] = k.split(TAB);
    merged.set(k, {
      source,
      medium: medium || null,
      campaign: campaign || null,
      sessions: 0,
      orders: 0,
      revenue: 0,
      conversion_rate: null,
    });
  }

  const list = [...merged].map(([k, c]) => {
    const cost = spent.get(k) ?? 0;
    return {
      ...c,
      revenue: money(c.revenue),
      cost: money(cost),
      roas: cost > 0 ? Number((c.revenue / cost).toFixed(2)) : null,
      cost_per_order: cost > 0 && c.orders > 0 ? money(cost / c.orders) : null,
    };
  });
  list.sort((a, b) => b.revenue - a.revenue || b.cost - a.cost);

  const total = money([...spent.values()].reduce((n, v) => n + v, 0));
  const revenue = list.reduce((n, c) => n + (c.cost > 0 ? c.revenue : 0), 0);
  return {
    campaigns: list,
    costs: {
      currency,
      total,
      /** Revenue of the campaigns that have costs ÷ their costs */
      roas: total > 0 ? Number((revenue / total).toFixed(2)) : null,
      other_currencies: [...others].map(([cur, cost]) => ({
        currency: cur,
        cost: money(cost),
      })),
    },
  };
}
