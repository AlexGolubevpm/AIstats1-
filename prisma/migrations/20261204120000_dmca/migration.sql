-- ADR 0024: DMCA takedown notices from xhubtraffic.com/dmca and their attachments. Only adds tables.
-- CreateEnum
CREATE TYPE "DmcaStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'CLOSED');

-- CreateEnum
CREATE TYPE "DmcaResolution" AS ENUM ('REMOVED', 'REJECTED', 'DUPLICATE', 'OTHER');

-- CreateTable
CREATE TABLE "DmcaComplaint" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "siteId" TEXT,
    "domain" TEXT NOT NULL,
    "urls" JSONB NOT NULL,
    "description" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT,
    "phone" TEXT,
    "signature" TEXT NOT NULL,
    "statements" BOOLEAN NOT NULL,
    "referrer" TEXT,
    "ipHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "status" "DmcaStatus" NOT NULL DEFAULT 'NEW',
    "resolution" "DmcaResolution",
    "assignee" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "takenAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "DmcaComplaint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmcaFile" (
    "id" TEXT NOT NULL,
    "complaintId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "DmcaFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DmcaComplaint_number_key" ON "DmcaComplaint"("number");

-- CreateIndex
CREATE INDEX "DmcaComplaint_status_createdAt_idx" ON "DmcaComplaint"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DmcaComplaint_ipHash_createdAt_idx" ON "DmcaComplaint"("ipHash", "createdAt");

-- CreateIndex
CREATE INDEX "DmcaFile_complaintId_idx" ON "DmcaFile"("complaintId");

-- AddForeignKey
ALTER TABLE "DmcaComplaint" ADD CONSTRAINT "DmcaComplaint_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmcaFile" ADD CONSTRAINT "DmcaFile_complaintId_fkey" FOREIGN KEY ("complaintId") REFERENCES "DmcaComplaint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

