-- Stored conversations with the assistant, and a kind for ideas (decision 58).
--
-- What `prisma migrate diff` generates. Existing ideas get kind 'other' from
-- the column default as they are copied into the new Idea table. Old Change
-- rows keep ideas without a kind in their snapshots; undo reads those as
-- 'other' too (see placeFromSnapshot in src/services/change-log.ts). No
-- conversation existed before (they lived in server memory), so nothing else
-- moves.

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tripId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'trip',
    "subjectId" TEXT,
    "subjectName" TEXT NOT NULL DEFAULT '',
    "createdByKind" TEXT NOT NULL,
    "createdByLabel" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "lastMessageAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Conversation_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ConversationMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'done',
    "authorKind" TEXT NOT NULL,
    "authorLabel" TEXT NOT NULL,
    "authorUserId" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "flow" TEXT,
    "context" TEXT,
    "model" TEXT NOT NULL DEFAULT '[]',
    "parts" TEXT NOT NULL DEFAULT '[]',
    "doneReason" TEXT,
    "error" TEXT,
    "chars" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ConversationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Idea" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "placeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "link" TEXT,
    "bookAhead" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    CONSTRAINT "Idea_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Idea" ("bookAhead", "createdAt", "id", "link", "note", "placeId", "position", "title", "updatedAt") SELECT "bookAhead", "createdAt", "id", "link", "note", "placeId", "position", "title", "updatedAt" FROM "Idea";
DROP TABLE "Idea";
ALTER TABLE "new_Idea" RENAME TO "Idea";
CREATE INDEX "Idea_placeId_position_idx" ON "Idea"("placeId", "position");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Conversation_tripId_lastMessageAt_idx" ON "Conversation"("tripId", "lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationMessage_conversationId_seq_key" ON "ConversationMessage"("conversationId", "seq");

