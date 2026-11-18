-- Migration 0006 (SQLite / Cloudflare D1). Twin: ../postgres/0006_pageview_paths.sql
--
-- Pageviews store the path (and query) only, as the library's handler does. Earlier the
-- API stored absolute URLs; this turns them into paths so both count as the same page.

UPDATE events
SET url = CASE
  WHEN instr(substr(url, instr(url, '://') + 3), '/') > 0
    THEN substr(substr(url, instr(url, '://') + 3), instr(substr(url, instr(url, '://') + 3), '/'))
  ELSE '/'
END
WHERE type = 'pageview' AND (url LIKE 'http://%' OR url LIKE 'https://%');
