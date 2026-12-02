-- CreateTable
CREATE TABLE "AiProviderConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "baseUrl" TEXT,
    "apiKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AiAssistantSetting" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'assistant',
    "providerId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "maxTokens" INTEGER,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AiAssistantSetting_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "AiProviderConfig" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "AiProviderConfig_name_key" ON "AiProviderConfig"("name");
