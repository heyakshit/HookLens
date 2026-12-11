-- CreateEnum
CREATE TYPE "ReplayStatus" AS ENUM ('IN_PROGRESS', 'SUCCEEDED', 'HTTP_ERROR', 'TRANSPORT_ERROR', 'TIMED_OUT');

-- CreateTable
CREATE TABLE "ReplayAttempt" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "status" "ReplayStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "httpStatus" SMALLINT,
    "responseBody" VARCHAR(16384),
    "responseBodyTruncated" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER,
    "errorCode" VARCHAR(64),
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "ReplayAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReplayAttempt_eventId_startedAt_idx" ON "ReplayAttempt"("eventId", "startedAt" DESC);

-- AddForeignKey
ALTER TABLE "ReplayAttempt" ADD CONSTRAINT "ReplayAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "WebhookEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
