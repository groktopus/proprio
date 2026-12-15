CREATE TABLE "github_device_installations" (
	"company_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"owner_login" text NOT NULL,
	"owner_type" text NOT NULL,
	"repository_selection" text NOT NULL,
	"authorized_by_user_id" text NOT NULL,
	"authorized_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "github_device_installations_company_id_app_id_installation_id_pk" PRIMARY KEY("company_id","app_id","installation_id")
);
--> statement-breakpoint
ALTER TABLE "github_device_authorizations" DROP CONSTRAINT "github_device_auth_state_ck";--> statement-breakpoint
ALTER TABLE "github_device_authorizations" ALTER COLUMN "repository" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "github_device_installations" ADD CONSTRAINT "github_device_installations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_device_authorizations" ADD CONSTRAINT "github_device_auth_state_ck" CHECK (
    ("github_device_authorizations"."status" = 'pending'
      and "github_device_authorizations"."user_code" is not null and "github_device_authorizations"."credential_material" is not null and "github_device_authorizations"."finished_at" is null)
    or ("github_device_authorizations"."status" = 'awaiting_installation'
      and "github_device_authorizations"."user_code" is null and "github_device_authorizations"."credential_material" is not null and "github_device_authorizations"."finished_at" is null)
    or ("github_device_authorizations"."status" = 'awaiting_installation_selection'
      and "github_device_authorizations"."user_code" is null and "github_device_authorizations"."credential_material" is not null and "github_device_authorizations"."finished_at" is null)
    or ("github_device_authorizations"."status" in ('completed', 'denied', 'expired', 'cancelled')
      and "github_device_authorizations"."user_code" is null and "github_device_authorizations"."credential_material" is null
      and "github_device_authorizations"."finished_at" is not null and "github_device_authorizations"."poll_lease_id" is null)
  );