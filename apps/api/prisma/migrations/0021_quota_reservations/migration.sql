-- Tracked quota reservations: idempotent settle/release and expiry of abandoned reservations. Additive only.
CREATE TABLE "provider_quota_reservations" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelKey" TEXT NOT NULL,
    "reservedTokens" BIGINT NOT NULL,
    "entries" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "provider_quota_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_quota_reservations_status_check" CHECK ("status" IN ('RESERVED','SETTLED','RELEASED','EXPIRED'))
);
CREATE INDEX "provider_quota_reservations_tenantId_providerId_status_expiresAt_idx" ON "provider_quota_reservations"("tenantId", "providerId", "status", "expiresAt");
ALTER TABLE "provider_quota_reservations" ADD CONSTRAINT "provider_quota_reservations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "provider_quota_reservations" ADD CONSTRAINT "provider_quota_reservations_tenantId_providerId_fkey" FOREIGN KEY ("tenantId", "providerId") REFERENCES "provider_connections"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "provider_quota_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_quota_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_quota_reservations_tenant_isolation ON "provider_quota_reservations"
USING ("tenantId"::text = current_setting('app.tenant_id', true))
WITH CHECK ("tenantId"::text = current_setting('app.tenant_id', true));
