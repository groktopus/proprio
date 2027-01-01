CREATE TABLE "quality_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"run_id" uuid,
	"evidence_key" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"rubric_key" text NOT NULL,
	"rubric_version" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"reviewer_type" text NOT NULL,
	"disposition" text NOT NULL,
	"criteria" jsonb NOT NULL,
	"supersedes_id" uuid,
	"submission_key" uuid NOT NULL,
	"submission_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quality_assessments" ADD CONSTRAINT "quality_assessments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_assessments" ADD CONSTRAINT "quality_assessments_task_owner_fk" FOREIGN KEY ("company_id","issue_id") REFERENCES "public"."issues"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quality_assessments_issue_history_idx" ON "quality_assessments" USING btree ("company_id","issue_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "quality_assessments_submission_uq" ON "quality_assessments" USING btree ("company_id","issue_id","reviewer_type","reviewer_id","submission_key");--> statement-breakpoint
CREATE UNIQUE INDEX "quality_assessments_supersedes_uq" ON "quality_assessments" USING btree ("supersedes_id");
