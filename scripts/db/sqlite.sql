PRAGMA trusted_schema=OFF;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS traffic_snapshot(
  id TEXT PRIMARY KEY, at INTEGER NOT NULL CHECK(at>0), body TEXT NOT NULL CHECK(json_valid(body))
) STRICT;
CREATE TABLE IF NOT EXISTS traffic_attempt(
  id TEXT PRIMARY KEY, attempted INTEGER NOT NULL, success INTEGER NOT NULL CHECK(success IN(0,1))
) STRICT;
CREATE TABLE IF NOT EXISTS traffic_budget(
  month TEXT NOT NULL, layer TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(month,layer)
) STRICT;
