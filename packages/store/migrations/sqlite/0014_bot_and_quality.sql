CREATE TABLE daily_bots (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  host TEXT NOT NULL,
  bot_category TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, host, bot_category, bot_name)
);
