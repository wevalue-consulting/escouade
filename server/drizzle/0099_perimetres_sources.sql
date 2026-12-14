CREATE TABLE "source_service_scopes" (
	"server_id" text NOT NULL,
	"tool_name" text NOT NULL,
	"service_name" text,
	CONSTRAINT "source_service_scopes_server_id_tool_name_pk" PRIMARY KEY("server_id","tool_name")
);
--> statement-breakpoint
ALTER TABLE "source_service_scopes" ADD CONSTRAINT "source_service_scopes_server_id_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;