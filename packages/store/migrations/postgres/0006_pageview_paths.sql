-- Migration 0006 (Postgres). Twin: ../sqlite/0006_pageview_paths.sql
--
-- Pageviews store the path (and query) only, as the library's handler does. Earlier the
-- API stored absolute URLs; this turns them into paths so both count as the same page.

UPDATE events
SET url = CASE
  WHEN strpos(substr(url, strpos(url, '://') + 3), '/') > 0
    THEN substr(substr(url, strpos(url, '://') + 3), strpos(substr(url, strpos(url, '://') + 3), '/'))
  ELSE '/'
END
WHERE type = 'pageview' AND (url LIKE 'http://%' OR url LIKE 'https://%');
