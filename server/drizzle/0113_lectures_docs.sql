CREATE TABLE "thread_docs_reads" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"readings" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "thread_docs_reads" ADD CONSTRAINT "thread_docs_reads_thread_id_channel_threads_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_threads"("thread_id") ON DELETE cascade ON UPDATE no action;