CREATE TABLE "github_device_repository_bindings" (
	"company_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"authorized_by_user_id" text NOT NULL,
	"authorized_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "github_device_repository_bindings_company_id_app_id_repository_id_pk" PRIMARY KEY("company_id","app_id","repository_id")
);
--> statement-breakpoint
ALTER TABLE "github_device_repository_bindings" ADD CONSTRAINT "github_device_repository_bindings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;