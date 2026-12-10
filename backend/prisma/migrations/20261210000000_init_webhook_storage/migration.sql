-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "WebhookInbox" (
    "id" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "name" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" UUID NOT NULL,
    "inboxId" UUID NOT NULL,
    "method" VARCHAR(16) NOT NULL,
    "path" TEXT NOT NULL,
    "contentType" TEXT,
    "headers" JSONB NOT NULL,
    "body" JSONB,
    "rawBody" BYTEA NOT NULL,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookInbox_tokenHash_key" ON "WebhookInbox"("tokenHash");

-- CreateIndex
CREATE INDEX "WebhookEvent_inboxId_receivedAt_idx" ON "WebhookEvent"("inboxId", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "WebhookEvent_receivedAt_idx" ON "WebhookEvent"("receivedAt" DESC);

-- AddForeignKey
ALTER TABLE "WebhookEvent" ADD CONSTRAINT "WebhookEvent_inboxId_fkey" FOREIGN KEY ("inboxId") REFERENCES "WebhookInbox"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
