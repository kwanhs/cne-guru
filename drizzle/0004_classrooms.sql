CREATE TABLE `classrooms` (
	`owner` text NOT NULL,
	`course` text NOT NULL,
	`meeting` text,
	`lease` text NOT NULL,
	`started` integer NOT NULL,
	PRIMARY KEY(`owner`, `course`)
);
