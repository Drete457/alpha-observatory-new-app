CREATE TABLE `api_access_tokens` (
	`id` char(36) NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` varchar(255),
	`token_prefix` varchar(16) NOT NULL,
	`token_hash` char(64) NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	`last_used_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by_id` char(36),
	CONSTRAINT `api_access_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_api_access_tokens_hash` UNIQUE(`token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
ALTER TABLE `api_access_tokens` ADD CONSTRAINT `fk_api_access_tokens_created_by` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_api_access_tokens_expires` ON `api_access_tokens` (`expires_at`);--> statement-breakpoint
CREATE TRIGGER `trg_api_access_tokens_audit_ai`
AFTER INSERT ON `api_access_tokens`
FOR EACH ROW
BEGIN
  INSERT INTO `audit_logs`
    (`id`, `action`, `user_id`, `entity_type`, `entity_id`, `previous_data`, `new_data`, `ip_address`, `user_agent`, `occurred_at`)
  VALUES
    (UUID(),
     'create',
     @audit_user_id,
     'api_access_tokens',
     `NEW`.`id`,
     NULL,
     JSON_OBJECT('created_at', `NEW`.`created_at`, 'created_by_id', `NEW`.`created_by_id`, 'description', `NEW`.`description`, 'expires_at', `NEW`.`expires_at`, 'id', `NEW`.`id`, 'last_used_at', `NEW`.`last_used_at`, 'name', `NEW`.`name`, 'token_hash', `NEW`.`token_hash`, 'token_prefix', `NEW`.`token_prefix`),
     @audit_ip,
     @audit_user_agent,
     CURRENT_TIMESTAMP(3));
END;
--> statement-breakpoint
CREATE TRIGGER `trg_api_access_tokens_audit_ad`
AFTER DELETE ON `api_access_tokens`
FOR EACH ROW
BEGIN
  INSERT INTO `audit_logs`
    (`id`, `action`, `user_id`, `entity_type`, `entity_id`, `previous_data`, `new_data`, `ip_address`, `user_agent`, `occurred_at`)
  VALUES
    (UUID(),
     'delete',
     @audit_user_id,
     'api_access_tokens',
     `OLD`.`id`,
     JSON_OBJECT('created_at', `OLD`.`created_at`, 'created_by_id', `OLD`.`created_by_id`, 'description', `OLD`.`description`, 'expires_at', `OLD`.`expires_at`, 'id', `OLD`.`id`, 'last_used_at', `OLD`.`last_used_at`, 'name', `OLD`.`name`, 'token_hash', `OLD`.`token_hash`, 'token_prefix', `OLD`.`token_prefix`),
     NULL,
     @audit_ip,
     @audit_user_agent,
     CURRENT_TIMESTAMP(3));
END;
