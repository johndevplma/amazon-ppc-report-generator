CREATE TABLE `campaign_types` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`removed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_types_name_uq` ON `campaign_types` (lower("name")) WHERE removed_at IS NULL;--> statement-breakpoint
CREATE TABLE `listing_campaign_counts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`as_of` text NOT NULL,
	`author_id` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`listing_id` integer NOT NULL,
	`active` integer,
	`counts` text DEFAULT '{}' NOT NULL,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ccounts_listing_idx` ON `listing_campaign_counts` (`listing_id`,`as_of`);--> statement-breakpoint
CREATE TABLE `listing_va` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`as_of` text NOT NULL,
	`author_id` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`listing_id` integer NOT NULL,
	`name` text,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `lva_listing_idx` ON `listing_va` (`listing_id`,`as_of`);--> statement-breakpoint
CREATE TABLE `sheet_syncs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`user_id` integer,
	`source` text NOT NULL,
	`filename` text,
	`counts` text DEFAULT '{}' NOT NULL,
	`stats` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_listing_inventory` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`as_of` text NOT NULL,
	`author_id` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`listing_id` integer NOT NULL,
	`quantity` integer,
	`remark` text,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_listing_inventory`("id", "as_of", "author_id", "source", "created_at", "listing_id", "quantity", "remark") SELECT "id", "as_of", "author_id", "source", "created_at", "listing_id", "quantity", "remark" FROM `listing_inventory`;--> statement-breakpoint
DROP TABLE `listing_inventory`;--> statement-breakpoint
ALTER TABLE `__new_listing_inventory` RENAME TO `listing_inventory`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `inv_listing_idx` ON `listing_inventory` (`listing_id`,`as_of`);--> statement-breakpoint
CREATE TABLE `__new_listing_status` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`as_of` text NOT NULL,
	`author_id` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`listing_id` integer NOT NULL,
	`status` text,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_listing_status`("id", "as_of", "author_id", "source", "created_at", "listing_id", "status") SELECT "id", "as_of", "author_id", "source", "created_at", "listing_id", "status" FROM `listing_status`;--> statement-breakpoint
DROP TABLE `listing_status`;--> statement-breakpoint
ALTER TABLE `__new_listing_status` RENAME TO `listing_status`;--> statement-breakpoint
CREATE INDEX `status_listing_idx` ON `listing_status` (`listing_id`,`as_of`);--> statement-breakpoint
ALTER TABLE `accounts` ADD `inactive_at` text;--> statement-breakpoint
ALTER TABLE `asin_buybox` ADD `our_price_cents` integer;--> statement-breakpoint
ALTER TABLE `reports` ADD `sheet_sync_id` integer REFERENCES sheet_syncs(id);