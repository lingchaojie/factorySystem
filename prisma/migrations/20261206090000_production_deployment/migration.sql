CREATE TYPE "DeploymentStatus" AS ENUM (
    'queued', 'preparing', 'switching', 'verifying', 'rolling_back',
    'succeeded', 'rolled_back', 'failed'
);

CREATE TABLE "ProductionRelease" (
    "revision" TEXT NOT NULL,
    "archiveSha256" TEXT NOT NULL,
    "archiveSize" INTEGER NOT NULL,
    "schemaSha256" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProductionRelease_pkey" PRIMARY KEY ("revision")
);

CREATE TABLE "ProductionDeployment" (
    "id" TEXT NOT NULL,
    "releaseRevision" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "status" "DeploymentStatus" NOT NULL DEFAULT 'queued',
    "message" TEXT,
    "previousImage" TEXT,
    "previousRevision" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "ProductionDeployment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProductionDeployment_releaseRevision_fkey"
        FOREIGN KEY ("releaseRevision") REFERENCES "ProductionRelease"("revision")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "ProductionDeployment_createdAt_idx" ON "ProductionDeployment"("createdAt");

CREATE UNIQUE INDEX "ProductionDeployment_single_active"
ON "ProductionDeployment" ((1))
WHERE "status" IN ('queued', 'preparing', 'switching', 'verifying', 'rolling_back');
