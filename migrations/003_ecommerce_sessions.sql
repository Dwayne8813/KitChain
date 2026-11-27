CREATE TABLE IF NOT EXISTS `sessions` (
  `sid` VARCHAR(128) NOT NULL,
  `expires` DATETIME NOT NULL,
  `data` MEDIUMTEXT NOT NULL,
  PRIMARY KEY (`sid`),
  KEY `idx_sessions_expires` (`expires`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `login_attempts` (
  `attempt_key` CHAR(64) NOT NULL,
  `attempts` INT UNSIGNED NOT NULL DEFAULT 0,
  `window_started_at` DATETIME NOT NULL,
  `locked_until` DATETIME NULL,
  PRIMARY KEY (`attempt_key`),
  KEY `idx_login_attempts_lock` (`locked_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
