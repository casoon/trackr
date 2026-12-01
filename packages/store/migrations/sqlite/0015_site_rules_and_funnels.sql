CREATE TABLE site_rules (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  rules TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE events ADD COLUMN is_key_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN page_path TEXT;
ALTER TABLE events ADD COLUMN content_group TEXT;
ALTER TABLE events ADD COLUMN business_relevant INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN intent TEXT;
ALTER TABLE events ADD COLUMN interest_score INTEGER;

-- Existing pageviews can still match a path-based funnel.
UPDATE events SET page_path = substr(url, 1, min(instr(url || '?', '?'), instr(url || '#', '#')) - 1) WHERE type = 'pageview' AND substr(url, 1, 1) = '/';

ALTER TABLE ecommerce_events ADD COLUMN session_id TEXT;
ALTER TABLE ecommerce_events ADD COLUMN is_key_event INTEGER NOT NULL DEFAULT 0;

CREATE TABLE funnel_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  funnel_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  sessions INTEGER NOT NULL,
  PRIMARY KEY (site_id, day, funnel_id, revision, step_index)
);

CREATE TABLE business_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  dimension TEXT NOT NULL,
  value TEXT NOT NULL,
  pageviews INTEGER NOT NULL,
  key_events INTEGER NOT NULL,
  interest_sum INTEGER NOT NULL,
  interest_count INTEGER NOT NULL,
  PRIMARY KEY (site_id, day, dimension, value)
);

CREATE TABLE business_archive (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (site_id, day)
);

CREATE VIEW site_funnel_steps AS
SELECT r.site_id, json_extract(f.value, '$.id') AS funnel_id,
  json_extract(f.value, '$.revision') AS revision, CAST(step.key AS INTEGER) AS step_index,
  json_extract(step.value, '$.type') AS kind, json_extract(step.value, '$.field') AS field, needle.value AS needle
FROM site_rules r
CROSS JOIN json_each(r.rules, '$.funnels') f
CROSS JOIN json_each(f.value, '$.steps') step
CROSS JOIN json_each(step.value, '$.match') needle
UNION ALL
SELECT s.id, 'shop', 'standard-1', 0, 'ecommerce', NULL, 'product_view' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 1, 'ecommerce', NULL, 'add_to_cart' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 2, 'ecommerce', NULL, 'checkout' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 3, 'ecommerce', NULL, 'purchase' FROM sites s;
