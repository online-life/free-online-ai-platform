import { withTenantTransaction } from "../../infrastructure/database/transaction";
import type { EcosystemActor, EcosystemConnectionRow, EcosystemReader } from "./ecosystem.service";

const select = {
  id: true, key: true, displayName: true, providerType: true, baseUrl: true, enabled: true, status: true,
  billingMode: true, freeTierStatus: true, metadata: true, credentialId: true,
  lastSuccessfulTest: true, lastErrorCode: true, lastModelSync: true,
  healthChecks: { orderBy: { checkedAt: "desc" as const }, take: 1, select: { available: true, checkedAt: true, latencyMs: true, errorCode: true } },
  models: {
    orderBy: { modelId: "asc" as const }, take: 1000,
    select: {
      modelId: true, displayName: true, enabled: true, visible: true, privacyApproved: true, billingMode: true, freeTierStatus: true,
      officialDocumentationUrl: true, metadata: true, lastVerifiedAt: true,
    },
  },
} as const;

type Row = Awaited<ReturnType<typeof load>>[number];
function load(actor: EcosystemActor, id?: string) {
  return withTenantTransaction(actor, (tx) => tx.providerConnection.findMany({
    where: {
      ...(id ? { id } : {}),
      OR: [
        { tenantId: actor.tenantId, projectId: actor.projectId || null },
        ...(actor.projectId ? [{ tenantId: actor.tenantId, projectId: null }] : []),
      ],
    },
    select,
    orderBy: { updatedAt: "desc" },
  }));
}

// Credential material is never selected: only whether a credential reference exists.
function toRow(row: Row): EcosystemConnectionRow {
  const { credentialId, healthChecks, ...rest } = row;
  return { ...rest, hasCredential: credentialId !== null, latestHealth: healthChecks[0] ?? null };
}

export class PrismaEcosystemReader implements EcosystemReader {
  async listConnections(actor: EcosystemActor) {
    return (await load(actor)).map(toRow);
  }
  async getConnection(actor: EcosystemActor, id: string) {
    const rows = await load(actor, id);
    return rows[0] ? toRow(rows[0]) : null;
  }
}
