-- Migration 002: allow engagement events (type 'engagement', seconds in props.seconds).
-- The client reports how long a page was visible when it is hidden.

ALTER TABLE trackr_events DROP CONSTRAINT IF EXISTS trackr_events_type_check;
ALTER TABLE trackr_events
  ADD CONSTRAINT trackr_events_type_check CHECK (type IN ('pageview', 'event', 'engagement'));
