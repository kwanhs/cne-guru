CREATE TABLE `participant_links` (
	`token` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`course_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `participant_link_course` ON `participant_links` (`owner_id`,`course_id`);