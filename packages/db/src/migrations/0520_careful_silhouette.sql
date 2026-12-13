CREATE TABLE "github_device_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"initiated_by_user_id" text NOT NULL,
	"app_client_id" text NOT NULL,
	"app_id" text NOT NULL,
	"repository" text NOT NULL,
	"user_code" text,
	"credential_material" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"poll_interval_seconds" integer NOT NULL,
	"next_poll_at" timestamp with time zone NOT NULL,
	"poll_lease_id" uuid,
	"poll_lease_expires_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "github_device_auth_positive_interval_ck" CHECK ("github_device_authorizations"."poll_interval_seconds" > 0),
	CONSTRAINT "github_device_auth_lease_pair_ck" CHECK (("github_device_authorizations"."poll_lease_id" is null) = ("github_device_authorizations"."poll_lease_expires_at" is null)),
	CONSTRAINT "github_device_auth_state_ck" CHECK (
    ("github_device_authorizations"."status" = 'pending'
      and "github_device_authorizations"."user_code" is not null and "github_device_authorizations"."credential_material" is not null and "github_device_authorizations"."finished_at" is null)
    or ("github_device_authorizations"."status" = 'awaiting_installation'
      and "github_device_authorizations"."user_code" is null and "github_device_authorizations"."credential_material" is not null and "github_device_authorizations"."finished_at" is null)
    or ("github_device_authorizations"."status" in ('completed', 'denied', 'expired', 'cancelled')
      and "github_device_authorizations"."user_code" is null and "github_device_authorizations"."credential_material" is null
      and "github_device_authorizations"."finished_at" is not null and "github_device_authorizations"."poll_lease_id" is null)
  )
);
--> statement-breakpoint
CREATE TABLE "github_device_repository_bindings" (
	"company_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"repository" text NOT NULL,
	"repository_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"authorized_by_user_id" text NOT NULL,
	"authorized_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "github_device_repository_bindings_company_id_app_id_repository_id_pk" PRIMARY KEY("company_id","app_id","repository_id")
);
--> statement-breakpoint
ALTER TABLE "github_device_authorizations" ADD CONSTRAINT "github_device_authorizations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_device_repository_bindings" ADD CONSTRAINT "github_device_repository_bindings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_device_auth_company_user_idx" ON "github_device_authorizations" USING btree ("company_id","initiated_by_user_id","created_at");--> statement-breakpoint
CREATE INDEX "github_device_auth_expiry_idx" ON "github_device_authorizations" USING btree ("expires_at") WHERE "github_device_authorizations"."finished_at" is null;