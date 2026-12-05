import { Prisma } from "@prisma/client";
import { withTenantTransaction } from "../../infrastructure/database/transaction";
import type { ProviderRequestScope } from "./provider.types";
import type { QuotaBucket, QuotaLedgerRepository, QuotaLimit, QuotaMetric, QuotaPeriod, QuotaReservationTrack, QuotaReserveEntry } from "./quota-ledger";

/** Tenant-scoped (row-level security on tenantId). Counters are incremented with a single atomic upsert. */
export class PrismaQuotaLedgerRepository implements QuotaLedgerRepository {
  private tenantScope(scope: ProviderRequestScope) { return { tenantId: scope.tenantId, projectId: "" }; }

  async listLimits(scope: ProviderRequestScope, providerId: string): Promise<QuotaLimit[]> {
    return withTenantTransaction(this.tenantScope(scope), async (tx) => {
      const rows = await tx.providerQuotaLimit.findMany({ where: { tenantId: scope.tenantId, providerId } });
      return rows.map((r) => ({ modelScope: r.modelScope, metric: r.metric as QuotaMetric, period: r.period as QuotaPeriod, limitValue: Number(r.limitValue) }));
    });
  }

  async replaceLimits(scope: ProviderRequestScope, providerId: string, limits: QuotaLimit[]): Promise<void> {
    await withTenantTransaction(this.tenantScope(scope), async (tx) => {
      await tx.providerQuotaLimit.deleteMany({ where: { tenantId: scope.tenantId, providerId } });
      if (limits.length) await tx.providerQuotaLimit.createMany({ data: limits.map((l) => ({ tenantId: scope.tenantId, providerId, modelScope: l.modelScope, metric: l.metric, period: l.period, limitValue: BigInt(l.limitValue) })) });
    });
  }

  async readBucket(scope: ProviderRequestScope, providerId: string, modelScope: string, period: QuotaPeriod, windowStart: Date): Promise<QuotaBucket> {
    return withTenantTransaction(this.tenantScope(scope), async (tx) => {
      const row = await tx.providerQuotaUsage.findUnique({ where: { tenantId_providerId_modelScope_period_windowStart: { tenantId: scope.tenantId, providerId, modelScope, period, windowStart } } });
      return { requests: Number(row?.requests ?? 0n), tokens: Number(row?.tokens ?? 0n) };
    });
  }

  async addToBuckets(scope: ProviderRequestScope, providerId: string, entries: Array<{ modelScope: string; period: QuotaPeriod; windowStart: Date }>, delta: QuotaBucket): Promise<void> {
    await withTenantTransaction(this.tenantScope(scope), async (tx) => {
      for (const e of entries) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "provider_quota_usage" ("tenantId", "providerId", "modelScope", "period", "windowStart", "requests", "tokens")
          VALUES (${scope.tenantId}::uuid, ${providerId}, ${e.modelScope}, ${e.period}, ${e.windowStart}, ${BigInt(delta.requests)}, ${BigInt(delta.tokens)})
          ON CONFLICT ("tenantId", "providerId", "modelScope", "period", "windowStart")
          DO UPDATE SET "requests" = "provider_quota_usage"."requests" + EXCLUDED."requests", "tokens" = "provider_quota_usage"."tokens" + EXCLUDED."tokens"`);
      }
    });
  }

  /**
   * One transaction. Each bucket row is created if missing, then raised by a single conditional UPDATE whose WHERE
   * clause carries the caps; the row lock serializes concurrent reservations, so a limit cannot be overshot.
   * If any bucket refuses, the transaction is rolled back and nothing is counted.
   */
  async reserve(scope: ProviderRequestScope, providerId: string, entries: QuotaReserveEntry[], delta: QuotaBucket, track?: QuotaReservationTrack): Promise<boolean> {
    const refused = Symbol("refused");
    try {
      await withTenantTransaction(this.tenantScope(scope), async (tx) => {
        for (const e of [...entries].sort((a, b) => `${a.modelScope}|${a.period}`.localeCompare(`${b.modelScope}|${b.period}`))) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "provider_quota_usage" ("tenantId", "providerId", "modelScope", "period", "windowStart", "requests", "tokens")
            VALUES (${scope.tenantId}::uuid, ${providerId}, ${e.modelScope}, ${e.period}, ${e.windowStart}, 0, 0)
            ON CONFLICT ("tenantId", "providerId", "modelScope", "period", "windowStart") DO NOTHING`);
          const updated = await tx.$executeRaw(Prisma.sql`
            UPDATE "provider_quota_usage" SET "requests" = "requests" + ${BigInt(delta.requests)}, "tokens" = "tokens" + ${BigInt(delta.tokens)}
            WHERE "tenantId" = ${scope.tenantId}::uuid AND "providerId" = ${providerId} AND "modelScope" = ${e.modelScope} AND "period" = ${e.period} AND "windowStart" = ${e.windowStart}
              AND (${e.requestCap === null ? null : BigInt(e.requestCap)}::bigint IS NULL OR "requests" + ${BigInt(delta.requests)} <= ${e.requestCap === null ? null : BigInt(e.requestCap)}::bigint)
              AND (${e.tokenCap === null ? null : BigInt(e.tokenCap)}::bigint IS NULL OR "tokens" + ${BigInt(delta.tokens)} <= ${e.tokenCap === null ? null : BigInt(e.tokenCap)}::bigint)`);
          if (updated === 0) throw refused;
        }
        // Same transaction: the counters and the reservation record commit or roll back together.
        if (track) await tx.$executeRaw(Prisma.sql`
          INSERT INTO "provider_quota_reservations" ("id", "tenantId", "providerId", "modelKey", "reservedTokens", "entries", "expiresAt")
          VALUES (${track.id}::uuid, ${scope.tenantId}::uuid, ${providerId}, ${track.modelKey}, ${BigInt(track.reservedTokens)}, ${JSON.stringify(track.entries)}::jsonb, ${track.expiresAt})`);
      });
      return true;
    } catch (error) {
      if (error === refused) return false;
      throw error;
    }
  }

  async adjust(scope: ProviderRequestScope, providerId: string, entries: Array<{ modelScope: string; period: QuotaPeriod; windowStart: Date }>, delta: QuotaBucket): Promise<void> {
    await withTenantTransaction(this.tenantScope(scope), async (tx) => {
      for (const e of entries) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "provider_quota_usage" SET "requests" = GREATEST(0, "requests" + ${BigInt(delta.requests)}), "tokens" = GREATEST(0, "tokens" + ${BigInt(delta.tokens)})
          WHERE "tenantId" = ${scope.tenantId}::uuid AND "providerId" = ${providerId} AND "modelScope" = ${e.modelScope} AND "period" = ${e.period} AND "windowStart" = ${e.windowStart}`);
      }
    });
  }

  async finish(scope: ProviderRequestScope, providerId: string, id: string, outcome: "SETTLED" | "RELEASED", now: Date): Promise<boolean> {
    return withTenantTransaction(this.tenantScope(scope), async (tx) => (await tx.$executeRaw(Prisma.sql`
      UPDATE "provider_quota_reservations" SET "status" = ${outcome}, "finishedAt" = ${now}
      WHERE "id" = ${id}::uuid AND "tenantId" = ${scope.tenantId}::uuid AND "providerId" = ${providerId} AND "status" = 'RESERVED'`)) === 1);
  }

  /** FOR UPDATE SKIP LOCKED: concurrent sweepers never reclaim the same row twice. */
  async reclaimExpired(scope: ProviderRequestScope, providerId: string, now: Date, limit: number): Promise<number> {
    return withTenantTransaction(this.tenantScope(scope), async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; reservedTokens: bigint; entries: Array<{ modelScope: string; period: QuotaPeriod; windowStart: string }> }>>(Prisma.sql`
        SELECT "id"::text AS id, "reservedTokens", "entries" FROM "provider_quota_reservations"
        WHERE "tenantId" = ${scope.tenantId}::uuid AND "providerId" = ${providerId} AND "status" = 'RESERVED' AND "expiresAt" <= ${now}
        ORDER BY "expiresAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED`);
      for (const row of rows) {
        await tx.$executeRaw(Prisma.sql`UPDATE "provider_quota_reservations" SET "status" = 'EXPIRED', "finishedAt" = ${now} WHERE "id" = ${row.id}::uuid`);
        for (const e of row.entries) {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "provider_quota_usage" SET "requests" = GREATEST(0, "requests" - 1), "tokens" = GREATEST(0, "tokens" - ${row.reservedTokens})
            WHERE "tenantId" = ${scope.tenantId}::uuid AND "providerId" = ${providerId} AND "modelScope" = ${e.modelScope} AND "period" = ${e.period} AND "windowStart" = ${new Date(e.windowStart)}`);
        }
      }
      return rows.length;
    });
  }
}
