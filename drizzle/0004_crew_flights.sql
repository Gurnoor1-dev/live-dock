CREATE TABLE IF NOT EXISTS crew_pilots (
  number integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ifc_user_id text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crew_flights (
  request_id text PRIMARY KEY,
  ifc_user_id text NOT NULL,
  aircraft_id text NOT NULL,
  callsign text NOT NULL,
  aircraft text NOT NULL,
  origin text NOT NULL,
  destination text NOT NULL,
  state text NOT NULL DEFAULT 'approved',
  dm_sent boolean NOT NULL DEFAULT false,
  flight_id text,
  minutes integer,
  approved_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);
