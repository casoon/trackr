CREATE TABLE dashboard_daily (
  id INTEGER PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  entry_host TEXT NOT NULL,
  entry_group TEXT NOT NULL,
  referrer TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  sessions INTEGER NOT NULL,
  visitors INTEGER NOT NULL,
  views INTEGER NOT NULL,
  engaged INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  key_events INTEGER NOT NULL,
  interest_sum INTEGER NOT NULL,
  interest_count INTEGER NOT NULL,
  zero_sessions INTEGER NOT NULL,
  repeat_sessions INTEGER NOT NULL
);

CREATE INDEX idx_dashboard_daily_site_day ON dashboard_daily (site_id, day);

CREATE TABLE dashboard_days (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (site_id, day)
);
