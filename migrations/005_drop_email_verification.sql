-- Email verification was removed from the application. Drop its unused columns.
ALTER TABLE `users` DROP INDEX `uq_users_verify_token`;

ALTER TABLE `users`
  DROP COLUMN `email_verified_at`,
  DROP COLUMN `email_verification_token_hash`,
  DROP COLUMN `email_verification_expires_at`,
  DROP COLUMN `email_verification_sent_at`;
