CREATE TABLE `subscription` (
    `id` CHAR(36) NOT NULL,
    `userId` VARCHAR(100) NOT NULL,
    `provider` ENUM('mistral', 'openai', 'elevenlabs', 'google', 'anthropic', 'xai', 'openrouter') NOT NULL,
    `encryptedLogin` TEXT NULL,
    `encryptedGrant` TEXT NULL,
    UNIQUE INDEX `subscription_userId_provider_key`(`userId`, `provider`),
    PRIMARY KEY (`id`),
    CONSTRAINT `subscription_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
