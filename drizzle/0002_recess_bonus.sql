ALTER TABLE recess_records ADD COLUMN bonus_kind TEXT
  CHECK (bonus_kind IS NULL OR bonus_kind IN ('chance', 'fate'));
--> statement-breakpoint
ALTER TABLE recess_records ADD COLUMN bonus_round INTEGER
  CHECK (bonus_round IS NULL OR bonus_round IN (1, 2));
--> statement-breakpoint
ALTER TABLE recess_records ADD COLUMN bonus_tile INTEGER
  CHECK (bonus_tile IS NULL OR bonus_tile IN (5, 13, 21, 29));
