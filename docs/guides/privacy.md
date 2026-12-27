---
title: Privacy
description: What the client sends, what the handler removes or derives, and what ends up in storage.
order: 1
---

## In the browser

The client sets no cookies and uses neither `localStorage` nor `sessionStorage`. Each event
contains:

- `type`, `url` (path plus query string) and `ts` (milliseconds),
- for pageviews: the referrer's **hostname** only, and the UTM parameters found in the URL,
  with the `utm_` prefix removed (`utm_source` → `source`),
- for custom events: `name` and the properties passed to `track()`.

## In the handler

Privacy options are merged with defaults: `anonymizeIp` and `stripPii` are `true` unless you
set them to `false`.

### `stripPii`

Query parameters are removed from `url` when their name matches one of these patterns
(case-insensitive): `email`/`mail`, `phone`, `name` and `first_name`/`last_name`/`full_name`/`user_name`/`display_name`,
`token`/`key`/`password`/`passwd`/`pass`/`secret`/`api_key`,
`address`/`street`/`city`/`zip`/`postal_code`, `user_id`/`uid`/`login`/`username`/`user`,
`ssn`/`social`/`tax_id`/`national_id`, `credit_card`/`card_number`/`cvv`/`cc`/`ccn`,
`ip_address`, `dob`/`date_of_birth`/`birthday`. Underscores may also be hyphens or left out.

Email addresses anywhere else in `url` (path and remaining parameters, also with `%40`), in
the referrer and in UTM values are replaced by `[redacted]`. Parameters of a full referrer URL
are removed by the same names.

Event properties are sanitized the same way: a property whose name matches a pattern gets
the value `[redacted]`; email addresses inside string values are replaced by `[redacted]`.

`stripQueryParams` removes further parameters from `url`. A trailing `*` matches a prefix:

```ts
createHandler({
  storage,
  privacy: { stripQueryParams: ["fbclid", "gclid", "mc_*"] },
});
```

### The session ID: `salt` and `anonymizeIp`

A session ID is only set when the handler has a `salt` provider. It hashes
`salt | siteId | IP | User-Agent` with SHA-256 and stores the first 16 hex characters as
`sessionId`. The salt is a random secret per site and UTC day: the same visitor keeps one ID
for the day and gets a new one the next day. Once the salt of a day is deleted, nobody can
check an IP against an ID of that day, not even with all IPs and browsers at hand. Without a
salt provider the event has no session ID; trackr never stores an unsalted hash.

```ts
import { createHandler, memorySalt } from "@casoon/trackr/server";

createHandler({ storage, salt: memorySalt() });
```

`memorySalt()` keeps the salts in memory and drops past days; it fits one long-running server.
Several instances (serverless functions, Workers) need a shared provider: `salt(siteId, day)`
of `@casoon/trackr-store` keeps the salt in the database and deletes earlier days when it
creates a new one. Any function `(siteId, day) => Promise<string>` works.

The client IP comes from `CF-Connecting-IP`, then `X-Real-IP`, then the first entry of
`X-Forwarded-For`; `clientIp: (request) => string | null` replaces that lookup. With
`anonymizeIp` (default), the handler first sets the last IPv4 octet to `0` (IPv6: keeps the
first four groups), so visitors of one network with the same browser share an ID.

The country comes from the `CF-IPCountry` header (`countryHeader` names another one, `false`
switches it off). Unknown (`XX`) and Tor (`T1`) give no country. trackr does no IP lookup.

Neither the IP nor the full User-Agent is stored. The handler stores the device class
(`desktop`, `mobile`, `tablet`), the browser (`Firefox`, `Edge`, `Chrome`, `Safari`, `Other`)
and the OS (`Android`, `iOS`, `Windows`, `ChromeOS`, `macOS`, `Linux`, `Other`).

### `botFilter`

With `botFilter: true`, a request is treated as a bot and answered with `200 OK` without
storing anything when:

- the User-Agent matches one of these patterns (case-insensitive): bot, crawler, spider,
  crawling, headless, phantom, selenium, google, bing, yahoo, baidu, facebook, twitter,
  linkedin, slack, discord, telegram, preview, curl, wget, monitoring, uptime, pingdom,
- the request has no `Accept-Language` header, or
- the User-Agent is shorter than 20 characters.

## Example

A custom event whose path and properties contain an email address, as stored (captured by
`examples/capture.mjs`):

```json
{
  "type": "event",
  "name": "signup_click",
  "url": "/users/[redacted]/settings",
  "props": {
    "plan": "pro",
    "email": "[redacted]",
    "note": "reply to [redacted]",
    "seats": 3
  },
  "ts": 1791961260000,
  "device": "mobile",
  "browser": "Chrome",
  "os": "Android",
  "sessionId": "514e109929bb83b7"
}
```

The request it came from is in `examples/requests.json`.

## Forwarding to third parties

The GA4 adapter sends events to Google from your server. Google receives your server's IP,
not the visitor's, and the session ID as `client_id`. Data is still processed by Google;
whether that needs consent or a data processing agreement depends on your use case.

Visitors who send Global Privacy Control (`Sec-GPC: 1`) are, by default, only counted
(`respectGpc: "count"`): the handler calls `storage.count({ siteId, url, ts })` with the page
path and stores nothing else; without `count` on the adapter the pageview is dropped.
`respectGpc: "drop"` stores nothing, `false` ignores the signal. `createForwarder()` passes
the signal on as `client.gpc` for a server in front of the portal.

What to write in the privacy policy and the record of processing, with templates:
[Privacy policy and records](../legal/).
