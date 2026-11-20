---
title: Event fields
description: The TrackrEvent type, who sets each field, and the matching Postgres column.
order: 2
---

```ts
interface TrackrEvent {
  type: "pageview" | "event" | "engagement";
  name?: string;
  url: string;
  referrer?: string;
  country?: string;
  device?: "desktop" | "mobile" | "tablet";
  browser?: string;
  os?: string;
  siteId?: string;
  sessionId?: string;
  utm?: Record<string, string>;
  props?: Record<string, string | number | boolean>;
  ts: number;
}
```

| Field | Set by | Content | Postgres column |
| --- | --- | --- | --- |
| `type` | client | `pageview`, `event`, or `engagement` (seconds the page was visible, in `props.seconds`, 1–1800) | `type` |
| `name` | client | event name from `track()` | `name` |
| `url` | client, cleaned by the handler | path and query string | `url` |
| `referrer` | client | referrer hostname (pixel: `ref` parameter) | `referrer_domain` |
| `country` | handler | ISO code from the `CF-IPCountry` header (`countryHeader`) | `country` |
| `device` | handler | from the User-Agent | `device` |
| `browser` | handler | from the User-Agent | `browser` |
| `os` | handler | from the User-Agent | `os` |
| `siteId` | handler | id of the site from `resolveSite`; only in multi-site setups | – |
| `sessionId` | handler | 16 hex characters, salted, changes daily; only with `salt` | `session_id` |
| `utm` | client | UTM parameters without the `utm_` prefix | `utm` (JSONB) |
| `props` | client, sanitized by the handler | properties from `track()` | `props` (JSONB) |
| `ts` | client (pixel: server) | Unix time in milliseconds | `ts` (TIMESTAMPTZ) |

The handler takes `type`, `name`, `url`, `referrer`, `utm`, `props` and `ts` from the request
body (and `siteId` when `resolveSite` is set) and ignores other fields. `device`, `browser`,
`os`, `country` and `sessionId` are always derived on the server, never taken from the client.

The handler passes `utm` through and the Postgres adapter writes `os` and `utm` since 0.3.0;
see the [changelog](../../../changelog/).
