CREATE TABLE `courses` (
	`owner_id` text NOT NULL,
	`course_id` text NOT NULL,
	`title` text NOT NULL,
	`revision` integer NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`owner_id`, `course_id`)
);
