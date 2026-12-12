-- AlterTable
ALTER TABLE `conversation` ADD COLUMN `discussionMode` ENUM('roundTable', 'autonomous') NOT NULL DEFAULT 'roundTable',
    ADD COLUMN `maxAutoTurns` INTEGER NOT NULL DEFAULT 6;

-- AlterTable
ALTER TABLE `message` ADD COLUMN `agentId` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `sharedMessage` ADD COLUMN `agentName` VARCHAR(255) NULL;

-- CreateTable
CREATE TABLE `conversationAgent` (
    `conversationId` CHAR(36) NOT NULL,
    `agentId` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL DEFAULT 0,
    `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `conversationAgent_agentId_agent_id_fk`(`agentId`),
    PRIMARY KEY (`conversationId`, `agentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `message_agentId_agent_id_fk` ON `message`(`agentId`);

-- AddForeignKey
ALTER TABLE `conversationAgent` ADD CONSTRAINT `conversationAgent_conversationId_conversation_id_fk` FOREIGN KEY (`conversationId`) REFERENCES `conversation`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `conversationAgent` ADD CONSTRAINT `conversationAgent_agentId_agent_id_fk` FOREIGN KEY (`agentId`) REFERENCES `agent`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `message` ADD CONSTRAINT `message_agentId_agent_id_fk` FOREIGN KEY (`agentId`) REFERENCES `agent`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION;
