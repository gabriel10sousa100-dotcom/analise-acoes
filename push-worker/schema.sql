CREATE TABLE IF NOT EXISTS push_schedules (
  uid TEXT PRIMARY KEY,
  reminders TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_devices (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  subscription TEXT NOT NULL,
  days INTEGER NOT NULL,
  sent TEXT NOT NULL DEFAULT '[]',
  next_check INTEGER NOT NULL DEFAULT 0,
  tested_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS push_devices_by_uid ON push_devices (uid);
CREATE INDEX IF NOT EXISTS push_devices_to_check ON push_devices (next_check);

CREATE TABLE IF NOT EXISTS push_rules (
  uid TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
