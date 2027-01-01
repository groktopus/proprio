CREATE TABLE "task_cohort_export_page_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"export_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"file_name" text NOT NULL,
	"page_offset" integer NOT NULL,
	"item_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_cohort_export_page_access" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_cohort_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"cutoff" timestamp with time zone NOT NULL,
	"window_from" timestamp with time zone NOT NULL,
	"window_to" timestamp with time zone NOT NULL,
	"selection" jsonb NOT NULL,
	"manifest" jsonb NOT NULL,
	"files" jsonb NOT NULL,
	"supersedes_export_id" uuid,
	"issue_ids" uuid[] NOT NULL,
	"run_ids" uuid[] NOT NULL,
	"invalidated" boolean DEFAULT false NOT NULL,
	"membership_cleared" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_cohort_export_page_access" ADD CONSTRAINT "task_cohort_export_page_access_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_cohort_exports" ADD CONSTRAINT "task_cohort_exports_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_cohort_export_page_access_company_export_idx" ON "task_cohort_export_page_access" USING btree ("company_id","export_id","created_at");--> statement-breakpoint
CREATE INDEX "task_cohort_exports_company_expiry_idx" ON "task_cohort_exports" USING btree ("company_id","expires_at");--> statement-breakpoint
CREATE INDEX "task_cohort_exports_company_uncleared_expiry_idx" ON "task_cohort_exports" USING btree ("company_id","expires_at","id") WHERE not "task_cohort_exports"."membership_cleared";--> statement-breakpoint
CREATE POLICY "task_cohort_export_page_access_insert_only" ON "task_cohort_export_page_access" AS PERMISSIVE FOR INSERT TO public WITH CHECK (true);