CREATE TABLE recess_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  class_id INTEGER NOT NULL,
  seat INTEGER NOT NULL,
  session_id TEXT,
  round INTEGER CHECK (round IN (1, 2)),
  question_id TEXT NOT NULL,
  tile_name TEXT NOT NULL,
  question_json TEXT NOT NULL CHECK (json_valid(question_json)),
  selected_index INTEGER,
  correct INTEGER CHECK (correct IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('answer', 'legacy')),
  recorded_at TEXT,
  received_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX recess_records_student ON recess_records(student_id, id DESC);
--> statement-breakpoint
CREATE INDEX recess_records_class ON recess_records(class_id, seat, id DESC);
--> statement-breakpoint
CREATE TABLE recess_points (
  student_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  record_id INTEGER NOT NULL REFERENCES recess_records(id),
  PRIMARY KEY (student_id, question_id)
);
