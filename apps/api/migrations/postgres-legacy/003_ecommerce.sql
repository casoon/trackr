-- Migration 003: E-commerce events table
-- Run after 001_sites_and_events.sql

CREATE TABLE IF NOT EXISTS ecommerce_events (
  id               SERIAL        PRIMARY KEY,
  site_id          UUID          NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  event_type       VARCHAR(50)   NOT NULL
                     CHECK (event_type IN ('product_view', 'add_to_cart', 'checkout', 'purchase')),
  product_id       VARCHAR(255),
  product_name     VARCHAR(255),
  product_category VARCHAR(255),
  product_price    DECIMAL(10,2),
  quantity         INTEGER       DEFAULT 1,
  currency         VARCHAR(3)    DEFAULT 'EUR',
  cart_value       DECIMAL(10,2),
  order_id         VARCHAR(255),
  revenue          DECIMAL(10,2),
  props            JSONB,
  ts               BIGINT        NOT NULL,
  created_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ecom_site_event  ON ecommerce_events (site_id, event_type);
CREATE INDEX IF NOT EXISTS idx_ecom_product_id  ON ecommerce_events (product_id);
CREATE INDEX IF NOT EXISTS idx_ecom_ts          ON ecommerce_events (ts DESC);
CREATE INDEX IF NOT EXISTS idx_ecom_order_id    ON ecommerce_events (order_id) WHERE order_id IS NOT NULL;
