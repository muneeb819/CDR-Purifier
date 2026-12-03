CREATE TABLE "cdrs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"dedupe_key" text NOT NULL,
	"callid" text,
	"ts" timestamp,
	"day" text,
	"hour" integer,
	"weekday" integer,
	"duration" integer DEFAULT 0 NOT NULL,
	"billed_duration" integer,
	"src_number" text,
	"dst_number" text,
	"billed_number" text,
	"area_code" text,
	"state" text,
	"state_code" text,
	"src_state" text,
	"number_type" text,
	"valid" boolean DEFAULT false NOT NULL,
	"account" text,
	"jurisdiction" text,
	"src_ip" text,
	"source" text,
	"direction" text,
	"disposition" text,
	"answered" boolean DEFAULT false NOT NULL,
	"success" boolean DEFAULT false NOT NULL,
	"transferred" boolean,
	"rate" double precision,
	"cost" double precision,
	"trunk" text,
	"outcome" text,
	"sip_code" integer,
	"pdd" double precision,
	"mos" double precision,
	"jitter" double precision,
	"latency" double precision,
	"packet_loss" double precision,
	"quality" integer DEFAULT 100 NOT NULL,
	"flags" text[] DEFAULT '{}' NOT NULL,
	"quarantined" boolean DEFAULT false NOT NULL,
	"raw" jsonb,
	"ingested_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"name" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"desired" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cdrs_dedupe_idx" ON "cdrs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "cdrs_ts_idx" ON "cdrs" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "cdrs_day_idx" ON "cdrs" USING btree ("day");--> statement-breakpoint
CREATE INDEX "cdrs_dst_idx" ON "cdrs" USING btree ("dst_number");--> statement-breakpoint
CREATE INDEX "cdrs_area_idx" ON "cdrs" USING btree ("area_code");--> statement-breakpoint
CREATE INDEX "cdrs_state_idx" ON "cdrs" USING btree ("state_code");--> statement-breakpoint
CREATE INDEX "cdrs_account_idx" ON "cdrs" USING btree ("account");