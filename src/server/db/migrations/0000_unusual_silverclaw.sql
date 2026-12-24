CREATE TABLE `accounts` (
	`user_id` char(36) NOT NULL,
	`type` varchar(50) NOT NULL,
	`provider` varchar(100) NOT NULL,
	`provider_account_id` varchar(200) NOT NULL,
	`refresh_token` text,
	`access_token` text,
	`expires_at` int,
	`token_type` varchar(100),
	`scope` text,
	`id_token` text,
	`session_state` varchar(255),
	CONSTRAINT `accounts_provider_provider_account_id_pk` PRIMARY KEY(`provider`,`provider_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `activities` (
	`id` char(36) NOT NULL,
	`activity_type_id` char(36) NOT NULL,
	`activity_date` datetime(3) NOT NULL,
	`title` varchar(255) NOT NULL,
	`notes` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	`created_by_id` char(36),
	`deleted_at` datetime(3),
	`deleted_by_id` char(36),
	CONSTRAINT `activities_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `activity_participants` (
	`id` char(36) NOT NULL,
	`activity_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`attended_at` datetime(3),
	`notes` text,
	`added_by_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `activity_participants_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_activity_participant` UNIQUE(`activity_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `activity_types` (
	`id` char(36) NOT NULL,
	`name` varchar(150) NOT NULL,
	`description` text,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by_id` char(36),
	CONSTRAINT `activity_types_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_activity_types_name` UNIQUE(`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` char(36) NOT NULL,
	`action` enum('create','update','delete','approve','reject','login','logout','export','import') NOT NULL,
	`user_id` char(36),
	`entity_type` varchar(100) NOT NULL,
	`entity_id` varchar(100) NOT NULL,
	`previous_data` json,
	`new_data` json,
	`ip_address` varchar(45),
	`user_agent` text,
	`occurred_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `pending_registrations` (
	`id` char(36) NOT NULL,
	`full_name` varchar(255) NOT NULL,
	`email` varchar(320) NOT NULL,
	`followed_by_id` char(36),
	`country_id` char(36),
	`local_hour` varchar(100),
	`media_contacted` json,
	`first_activity_date` datetime(3),
	`contacted_by_id` char(36),
	`gender` enum('male','female','other','prefer_not_to_say'),
	`group_age` enum('18-25','26-35','36-50','50+'),
	`occupation` varchar(255),
	`contact_type` enum('volunteer','beneficiary','partner','other'),
	`role_id` char(36),
	`status` enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
	`submitted_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`ip_address` varchar(45),
	`user_agent` text,
	`reviewed_by_id` char(36),
	`reviewed_at` datetime(3),
	`review_notes` text,
	`promoted_to_user_id` char(36),
	`pending_email` varchar(320) GENERATED ALWAYS AS (CASE WHEN `status` = 'pending' THEN `email` ELSE NULL END) STORED,
	CONSTRAINT `pending_registrations_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_pending_registrations_pending_email` UNIQUE(`pending_email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `permissions` (
	`id` char(36) NOT NULL,
	`key` varchar(100) NOT NULL,
	`description` varchar(255),
	CONSTRAINT `permissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_permissions_key` UNIQUE(`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `reception_entries` (
	`id` char(36) NOT NULL,
	`entry_date` datetime(3) NOT NULL,
	`user_id` char(36),
	`visitor_name` varchar(255),
	`purpose` varchar(255),
	`notes` text,
	`created_by_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `reception_entries_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `role_permissions` (
	`role_id` char(36) NOT NULL,
	`permission_id` char(36) NOT NULL,
	CONSTRAINT `role_permissions_role_id_permission_id_pk` PRIMARY KEY(`role_id`,`permission_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `roles` (
	`id` char(36) NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` varchar(255),
	`is_system` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `roles_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_roles_name` UNIQUE(`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `sessions` (
	`session_token` varchar(255) NOT NULL,
	`user_id` char(36) NOT NULL,
	`expires` datetime(3) NOT NULL,
	CONSTRAINT `sessions_session_token` PRIMARY KEY(`session_token`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `settings_countries` (
	`id` char(36) NOT NULL,
	`name` varchar(150) NOT NULL,
	`code` char(2) NOT NULL,
	`timezone` varchar(100) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	CONSTRAINT `settings_countries_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_settings_countries_code` UNIQUE(`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `settings_generic` (
	`id` varchar(100) NOT NULL,
	`value` json NOT NULL,
	`type` enum('string','number','boolean','json') NOT NULL,
	`description` varchar(255),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	`updated_by_id` char(36),
	CONSTRAINT `settings_generic_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `user_media` (
	`id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`media_type` varchar(100) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_media_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `user_social` (
	`id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`platform` varchar(100) NOT NULL,
	`handle` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_social_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `users` (
	`id` char(36) NOT NULL,
	`full_name` varchar(255) NOT NULL,
	`email` varchar(320) NOT NULL,
	`email_verified` datetime(3),
	`image` varchar(2048),
	`followed_by_id` char(36),
	`country_id` char(36),
	`local_hour` varchar(100),
	`media_contacted` json,
	`first_activity_date` datetime(3),
	`contacted_by_id` char(36),
	`gender` enum('male','female','other','prefer_not_to_say'),
	`group_age` enum('18-25','26-35','36-50','50+'),
	`occupation` varchar(255),
	`contact_type` enum('volunteer','beneficiary','partner','other'),
	`role_id` char(36) NOT NULL,
	`status` enum('active','inactive','suspended') NOT NULL DEFAULT 'active',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	`created_by_id` char(36),
	`deleted_at` datetime(3),
	`deleted_by_id` char(36),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_users_email` UNIQUE(`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `verification_tokens` (
	`identifier` varchar(255) NOT NULL,
	`token` varchar(255) NOT NULL,
	`expires` datetime(3) NOT NULL,
	CONSTRAINT `verification_tokens_identifier_token_pk` PRIMARY KEY(`identifier`,`token`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
ALTER TABLE `accounts` ADD CONSTRAINT `fk_accounts_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activities` ADD CONSTRAINT `fk_activities_type` FOREIGN KEY (`activity_type_id`) REFERENCES `activity_types`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activities` ADD CONSTRAINT `fk_activities_created_by` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activities` ADD CONSTRAINT `fk_activities_deleted_by` FOREIGN KEY (`deleted_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activity_participants` ADD CONSTRAINT `fk_activity_participants_activity` FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activity_participants` ADD CONSTRAINT `fk_activity_participants_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activity_participants` ADD CONSTRAINT `fk_activity_participants_added_by` FOREIGN KEY (`added_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activity_types` ADD CONSTRAINT `fk_activity_types_created_by` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_logs` ADD CONSTRAINT `fk_audit_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_followed_by` FOREIGN KEY (`followed_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_contacted_by` FOREIGN KEY (`contacted_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_country` FOREIGN KEY (`country_id`) REFERENCES `settings_countries`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_role` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_reviewed_by` FOREIGN KEY (`reviewed_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_registrations` ADD CONSTRAINT `fk_pending_promoted_to_user` FOREIGN KEY (`promoted_to_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reception_entries` ADD CONSTRAINT `fk_reception_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reception_entries` ADD CONSTRAINT `fk_reception_created_by` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_permissions` ADD CONSTRAINT `fk_role_permissions_role` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_permissions` ADD CONSTRAINT `fk_role_permissions_permission` FOREIGN KEY (`permission_id`) REFERENCES `permissions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sessions` ADD CONSTRAINT `fk_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settings_generic` ADD CONSTRAINT `fk_settings_generic_updated_by` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_media` ADD CONSTRAINT `fk_user_media_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_social` ADD CONSTRAINT `fk_user_social_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_followed_by` FOREIGN KEY (`followed_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_contacted_by` FOREIGN KEY (`contacted_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_country` FOREIGN KEY (`country_id`) REFERENCES `settings_countries`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_role` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_created_by` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `fk_users_deleted_by` FOREIGN KEY (`deleted_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_accounts_user` ON `accounts` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_activities_date` ON `activities` (`activity_date`);--> statement-breakpoint
CREATE INDEX `idx_activities_type` ON `activities` (`activity_type_id`);--> statement-breakpoint
CREATE INDEX `idx_activities_created_by` ON `activities` (`created_by_id`);--> statement-breakpoint
CREATE INDEX `idx_activities_deleted_at` ON `activities` (`deleted_at`);--> statement-breakpoint
CREATE INDEX `idx_activity_participants_user` ON `activity_participants` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_activity_participants_attended_at` ON `activity_participants` (`attended_at`);--> statement-breakpoint
CREATE INDEX `idx_activity_participants_added_by` ON `activity_participants` (`added_by_id`);--> statement-breakpoint
CREATE INDEX `idx_activity_types_active` ON `activity_types` (`is_active`);--> statement-breakpoint
CREATE INDEX `idx_audit_action` ON `audit_logs` (`action`);--> statement-breakpoint
CREATE INDEX `idx_audit_user` ON `audit_logs` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_entity` ON `audit_logs` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_occurred_at` ON `audit_logs` (`occurred_at`);--> statement-breakpoint
CREATE INDEX `idx_pending_status` ON `pending_registrations` (`status`);--> statement-breakpoint
CREATE INDEX `idx_pending_submitted_at` ON `pending_registrations` (`submitted_at`);--> statement-breakpoint
CREATE INDEX `idx_pending_email` ON `pending_registrations` (`email`);--> statement-breakpoint
CREATE INDEX `idx_pending_reviewed_by` ON `pending_registrations` (`reviewed_by_id`);--> statement-breakpoint
CREATE INDEX `idx_pending_promoted_to_user` ON `pending_registrations` (`promoted_to_user_id`);--> statement-breakpoint
CREATE INDEX `idx_reception_entry_date` ON `reception_entries` (`entry_date`);--> statement-breakpoint
CREATE INDEX `idx_reception_user` ON `reception_entries` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_reception_created_by` ON `reception_entries` (`created_by_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_user` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_settings_countries_active` ON `settings_countries` (`is_active`);--> statement-breakpoint
CREATE INDEX `idx_users_status` ON `users` (`status`);--> statement-breakpoint
CREATE INDEX `idx_users_role` ON `users` (`role_id`);--> statement-breakpoint
CREATE INDEX `idx_users_country` ON `users` (`country_id`);--> statement-breakpoint
CREATE INDEX `idx_users_followed_by` ON `users` (`followed_by_id`);--> statement-breakpoint
CREATE INDEX `idx_users_contacted_by` ON `users` (`contacted_by_id`);--> statement-breakpoint
CREATE INDEX `idx_users_first_activity_date` ON `users` (`first_activity_date`);--> statement-breakpoint
CREATE INDEX `idx_users_full_name` ON `users` (`full_name`);--> statement-breakpoint
CREATE INDEX `idx_users_deleted_at` ON `users` (`deleted_at`);
