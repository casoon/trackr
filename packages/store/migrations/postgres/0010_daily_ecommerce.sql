-- Migration 0010 (Postgres). Twin: ../sqlite/0010_daily_ecommerce.sql
--
-- ecommerce_events gains the visitor's source (referrer, utm source, medium and campaign,
-- tab-separated, as daily_stats 'source'; NULL when the event matched no visit), a coupon
-- code and its discount, and for purchases whether the order_id was added to a cart before
-- (from_cart, 1 or 0; set when stored). The session ID used to find the source is not stored.
--
-- daily_ecommerce: daily e-commerce totals per site, UTC day, dimension, value and
-- currency, kept after the raw e-commerce events are deleted with the site's retention.
-- Dimensions: 'total' (value ''), 'source', 'coupon', 'product' (id, name and category,
-- tab-separated) and 'category'. Only sums and counts; rates are computed when read.

ALTER TABLE ecommerce_events ADD COLUMN source TEXT;
ALTER TABLE ecommerce_events ADD COLUMN coupon TEXT;
ALTER TABLE ecommerce_events ADD COLUMN from_cart INTEGER;
ALTER TABLE ecommerce_events ADD COLUMN discount DOUBLE PRECISION;

CREATE INDEX IF NOT EXISTS idx_ecom_site_ts ON ecommerce_events (site_id, ts);

CREATE TABLE IF NOT EXISTS daily_ecommerce (
  site_id        TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day            TEXT    NOT NULL,
  dimension      TEXT    NOT NULL,
  value          TEXT    NOT NULL,
  currency       TEXT    NOT NULL,
  product_views  INTEGER NOT NULL DEFAULT 0,
  add_to_carts   INTEGER NOT NULL DEFAULT 0,
  checkouts      INTEGER NOT NULL DEFAULT 0,
  orders         INTEGER NOT NULL DEFAULT 0,
  purchases      INTEGER NOT NULL DEFAULT 0,
  units          INTEGER NOT NULL DEFAULT 0,
  revenue        DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount       DOUBLE PRECISION NOT NULL DEFAULT 0,
  carts          INTEGER NOT NULL DEFAULT 0,
  cart_orders    INTEGER NOT NULL DEFAULT 0,
  price_sum      DOUBLE PRECISION NOT NULL DEFAULT 0,
  price_count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, dimension, value, currency)
);
