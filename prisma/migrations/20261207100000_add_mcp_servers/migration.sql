-- CreateTable
CREATE TABLE `mcpServer` (
    `id` CHAR(36) NOT NULL,
    `userId` VARCHAR(100) NOT NULL,
    `name` VARCHAR(50) NOT NULL,
    `url` VARCHAR(2048) NOT NULL,
    `transport` ENUM('http', 'sse') NOT NULL DEFAULT 'http',
    `encryptedHeaders` TEXT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `mcpServer_userId_name_unique`(`userId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `mcpServer` ADD CONSTRAINT `mcpServer_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION;

