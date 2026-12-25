CREATE TABLE IF NOT EXISTS crew_pireps (
  id text PRIMARY KEY,
  pilot_ifc_user_id text NOT NULL,
  pilot_name text,
  callsign text NOT NULL,
  origin_icao text NOT NULL,
  destination_icao text NOT NULL,
  aircraft text NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 1200),
  remarks text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewer_ifc_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS crew_pireps_pilot_idx ON crew_pireps (pilot_ifc_user_id, created_at DESC);
