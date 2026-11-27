ALTER TABLE `orders`
  ADD COLUMN `tax_rate` DECIMAL(5,4) NOT NULL DEFAULT 0.1200 AFTER `tax`,
  ADD COLUMN `voided_by` INT NULL AFTER `reviewed_at`,
  ADD COLUMN `status_before_void` VARCHAR(30) NULL AFTER `reviewed_at`,
  ADD COLUMN `payment_status_before_void` VARCHAR(30) NULL AFTER `status_before_void`,
  ADD COLUMN `voided_at` DATETIME NULL AFTER `voided_by`,
  ADD COLUMN `restored_by` INT NULL AFTER `voided_at`,
  ADD COLUMN `restored_at` DATETIME NULL AFTER `restored_by`,
  ADD KEY `idx_orders_created_at` (`created_at`),
  ADD KEY `idx_orders_cashier_created` (`cashier_id`,`created_at`),
  ADD CONSTRAINT `fk_orders_voided_by` FOREIGN KEY (`voided_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_orders_restored_by` FOREIGN KEY (`restored_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

ALTER TABLE `payments`
  ADD COLUMN `cash_tendered` DECIMAL(12,2) NULL AFTER `amount`,
  ADD COLUMN `change_due` DECIMAL(12,2) NULL AFTER `cash_tendered`;

ALTER TABLE `categories`
  ADD COLUMN `is_archived` TINYINT(1) NOT NULL DEFAULT 0 AFTER `archived_at`;

UPDATE `categories` SET `is_archived` = 1 WHERE `archived_at` IS NOT NULL;

ALTER TABLE `products`
  ADD COLUMN `is_archived` TINYINT(1) NOT NULL DEFAULT 0 AFTER `archived_at`,
  ADD KEY `idx_products_availability` (`availability`,`status`);

UPDATE `products` SET `is_archived` = 1 WHERE `status` = 'archived' OR `archived_at` IS NOT NULL;

ALTER TABLE `customers`
  ADD COLUMN `is_archived` TINYINT(1) NOT NULL DEFAULT 0 AFTER `status`,
  ADD COLUMN `archived_at` DATETIME NULL AFTER `is_archived`;

ALTER TABLE `suppliers`
  ADD COLUMN `status` ENUM('active','inactive') NOT NULL DEFAULT 'active' AFTER `address`,
  ADD COLUMN `is_archived` TINYINT(1) NOT NULL DEFAULT 0 AFTER `status`,
  ADD COLUMN `archived_at` DATETIME NULL AFTER `is_archived`;

CREATE TABLE IF NOT EXISTS `purchase_orders` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `reference_number` VARCHAR(40) NOT NULL,
  `supplier_id` INT NOT NULL,
  `status` ENUM('pending','received','cancelled') NOT NULL DEFAULT 'pending',
  `total_amount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `created_by` INT NULL,
  `received_by` INT NULL,
  `received_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_orders_reference` (`reference_number`),
  KEY `idx_purchase_orders_status_created` (`status`,`created_at`),
  CONSTRAINT `fk_purchase_orders_supplier` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_purchase_orders_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_purchase_orders_received_by` FOREIGN KEY (`received_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `purchase_order_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `purchase_order_id` INT NOT NULL,
  `product_id` INT NOT NULL,
  `quantity` DECIMAL(12,3) NOT NULL,
  `unit_cost` DECIMAL(12,2) NOT NULL,
  `line_total` DECIMAL(12,2) NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_purchase_items_order` (`purchase_order_id`),
  KEY `idx_purchase_items_product` (`product_id`),
  CONSTRAINT `fk_purchase_items_order` FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_purchase_items_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;