-- CreateEnum
CREATE TYPE "GenerationTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "GenerationTask" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "subjectIndex" INTEGER,
    "name" TEXT NOT NULL,
    "group" TEXT,
    "startPage" INTEGER,
    "endPage" INTEGER,
    "status" "GenerationTaskStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "roadmapId" TEXT,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GenerationTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GenerationTask_jobId_idx" ON "GenerationTask"("jobId");

-- CreateIndex
CREATE INDEX "GenerationTask_spaceId_status_idx" ON "GenerationTask"("spaceId", "status");

-- CreateIndex
CREATE INDEX "GenerationTask_userId_idx" ON "GenerationTask"("userId");

-- CreateIndex
CREATE INDEX "GenerationTask_uploadId_idx" ON "GenerationTask"("uploadId");

-- CreateIndex
CREATE INDEX "GenerationTask_roadmapId_idx" ON "GenerationTask"("roadmapId");

-- AddForeignKey
ALTER TABLE "GenerationTask" ADD CONSTRAINT "GenerationTask_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationTask" ADD CONSTRAINT "GenerationTask_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "SyllabusUpload"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationTask" ADD CONSTRAINT "GenerationTask_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationTask" ADD CONSTRAINT "GenerationTask_roadmapId_fkey" FOREIGN KEY ("roadmapId") REFERENCES "Roadmap"("id") ON DELETE SET NULL ON UPDATE CASCADE;
