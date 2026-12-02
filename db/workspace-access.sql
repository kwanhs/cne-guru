CREATE TABLE IF NOT EXISTS `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email_hash` text NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`salt` text NOT NULL,
	`verified` integer DEFAULT 0 NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('workspace','superadmin'))
);

CREATE UNIQUE INDEX IF NOT EXISTS `accounts_email_hash_unique` ON `accounts` (`email_hash`);
CREATE TABLE IF NOT EXISTS `auth_limits` (
	`hash` text PRIMARY KEY NOT NULL,
	`attempts` integer NOT NULL,
	`expires` integer NOT NULL
);

CREATE TABLE IF NOT EXISTS `sessions` (
	`hash` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`expires` integer NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_invitations (hash TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('workspace','superadmin')), expires INTEGER NOT NULL);
