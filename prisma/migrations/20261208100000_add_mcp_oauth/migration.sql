-- AlterTable
ALTER TABLE `mcpServer` ADD COLUMN `authType` ENUM('headers', 'oauth') NOT NULL DEFAULT 'headers',
    ADD COLUMN `encryptedOAuth` MEDIUMTEXT NULL;

