CREATE TABLE "storefront_credentials" (
	"network_id" uuid PRIMARY KEY NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"secret_encrypted" text,
	"revealed_at" timestamp with time zone,
	"previous_encrypted" text,
	"previous_expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "storefront_credentials" ADD CONSTRAINT "storefront_credentials_network_id_networks_id_fk" FOREIGN KEY ("network_id") REFERENCES "public"."networks"("id") ON DELETE no action ON UPDATE no action;