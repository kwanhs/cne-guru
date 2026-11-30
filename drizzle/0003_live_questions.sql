CREATE TABLE `live_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`course` text NOT NULL,
	`body` text NOT NULL,
	`answered` integer DEFAULT 0 NOT NULL,
	`created` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_questions_course` ON `live_questions` (`owner`,`course`,`created`);