CREATE TABLE "local_thread_runs" (
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"parent_run_id" text,
	"events" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "local_thread_runs_thread_id_run_id_pk" PRIMARY KEY("thread_id","run_id")
);
--> statement-breakpoint
CREATE TABLE "local_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "local_thread_runs" ADD CONSTRAINT "local_thread_runs_thread_id_local_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."local_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "local_thread_runs_thread_created_idx" ON "local_thread_runs" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "local_threads_owner_idx" ON "local_threads" USING btree ("owner_id");