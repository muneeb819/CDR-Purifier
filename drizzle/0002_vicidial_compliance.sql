CREATE TABLE "dispositions" (
	"code" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"transfer" boolean DEFAULT false NOT NULL,
	"sale" boolean DEFAULT false NOT NULL,
	"dnc" boolean DEFAULT false NOT NULL,
	"label" text
);
--> statement-breakpoint
CREATE TABLE "source_state" (
	"name" text PRIMARY KEY NOT NULL,
	"cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suppression" (
	"phone" text NOT NULL,
	"list" text NOT NULL,
	"reason" text,
	"source" text,
	"added_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "campaign" text;--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "list_id" text;--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "lead_id" text;--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "status_category" text;--> statement-breakpoint
ALTER TABLE "cdrs" ADD COLUMN "sale" boolean;--> statement-breakpoint
CREATE UNIQUE INDEX "suppression_phone_list_idx" ON "suppression" USING btree ("phone","list");--> statement-breakpoint
CREATE INDEX "suppression_list_idx" ON "suppression" USING btree ("list");--> statement-breakpoint
CREATE INDEX "cdrs_campaign_idx" ON "cdrs" USING btree ("campaign");