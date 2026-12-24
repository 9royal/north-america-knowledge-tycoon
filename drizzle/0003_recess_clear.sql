CREATE TABLE recess_resets (
  student_id TEXT PRIMARY KEY,
  reset_at TEXT NOT NULL,
  version INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE recess_clear_requests (
  request_id TEXT PRIMARY KEY,
  student_ids TEXT NOT NULL,
  applied INTEGER NOT NULL DEFAULT 0
);
