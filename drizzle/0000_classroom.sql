CREATE TABLE IF NOT EXISTS classroom_rooms (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  teacher_id TEXT NOT NULL,
  title TEXT NOT NULL,
  class_id INTEGER NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 31),
  status TEXT NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby','active','paused','ended')),
  stage INTEGER NOT NULL DEFAULT 1 CHECK (stage >= 1),
  group_count INTEGER NOT NULL DEFAULT 6 CHECK (group_count BETWEEN 1 AND 40),
  rules_json TEXT NOT NULL CHECK (json_valid(rules_json)),
  state_json TEXT NOT NULL CHECK (json_valid(state_json)),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  create_request_id TEXT NOT NULL,
  create_fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (teacher_id, create_request_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS classroom_rooms_teacher_created
  ON classroom_rooms(teacher_id, created_at DESC);
