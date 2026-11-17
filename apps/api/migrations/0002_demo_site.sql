-- Migration 0002: demo site — the trackr homepage (trackr.casoon.de)
-- The id must match DEMO_SITE_ID in apps/api/wrangler.toml and
-- apps/dashboard/src/demo.ts.

INSERT INTO sites (id, name, domain)
VALUES ('2addac0b-14f6-4118-8bf5-36389b2c0c6f', 'trackr.casoon.de', 'trackr.casoon.de')
ON CONFLICT (id) DO NOTHING;
