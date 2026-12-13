CREATE TABLE "github_device_agent_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"installation_authorized_at" timestamp with time zone NOT NULL,
	"push" boolean DEFAULT false NOT NULL,
	"pull_requests" boolean DEFAULT false NOT NULL,
	"authorized_by_user_id" text NOT NULL,
	"authorized_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "github_device_agent_grants" ADD CONSTRAINT "github_device_agent_grants_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_device_agent_grants" ADD CONSTRAINT "github_device_agent_grants_company_agent_fk" FOREIGN KEY ("company_id","agent_id") REFERENCES "public"."agents"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_device_agent_grants" ADD CONSTRAINT "github_device_agent_grants_installation_fk" FOREIGN KEY ("company_id","app_id","installation_id") REFERENCES "public"."github_device_installations"("company_id","app_id","installation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_device_agent_grants_identity_uq" ON "github_device_agent_grants" USING btree ("company_id","agent_id","app_id","installation_id");
