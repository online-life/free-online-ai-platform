import { resolveSystem, type SystemKind } from "../providers/gateway-systems";
import { readProviderOfferMetadata } from "../providers/provider-ecosystem.schemas";
import { classifyCost, type CostClass } from "../providers/cost-class";
import { detectCodingAgents, type DetectedAgent } from "./coding-agent-detector";
import { detectLocalRuntimes, type DetectedRuntime } from "./local-runtime-detector";

/** Same freshness window the gateway uses before it will route to a provider. */
export const HEALTH_FRESHNESS_MS = 5 * 60_000;

export interface EcosystemModelRow {
  modelId: string;
  displayName: string;
  enabled: boolean;
  visible?: boolean;
  privacyApproved: boolean;
  billingMode: string;
  freeTierStatus: string;
  officialDocumentationUrl: string | null;
  metadata: unknown;
  lastVerifiedAt: Date | null;
}

export interface EcosystemConnectionRow {
  id: string;
  key: string;
  displayName: string;
  providerType: string;
  baseUrl: string;
  enabled: boolean;
  status: string;
  billingMode: string;
  freeTierStatus: string;
  metadata: unknown;
  hasCredential: boolean;
  lastSuccessfulTest: Date | null;
  lastErrorCode: string | null;
  lastModelSync: Date | null;
  latestHealth: { available: boolean; checkedAt: Date; latencyMs: number | null; errorCode: string | null } | null;
  models: EcosystemModelRow[];
}

export interface EcosystemReader {
  listConnections(actor: EcosystemActor): Promise<EcosystemConnectionRow[]>;
  getConnection(actor: EcosystemActor, id: string): Promise<EcosystemConnectionRow | null>;
}

export interface EcosystemActor { tenantId: string; userId: string; projectId: string }
export interface EcosystemAuthorizer { assertPermission(tenantId: string, userId: string, permission: string): Promise<void> }

export type ConnectionState = "NEVER_TESTED" | "VERIFIED" | "STALE" | "FAILED";

export { COST_CLASSES, classifyCost, type CostClass } from "../providers/cost-class";

export interface ModelCostView {
  costClass: CostClass;
  modelId: string;
  displayName: string;
  enabled: boolean;
  /** Console visibility only; hiding a model never changes whether it can be routed. */
  visible: boolean;
  billingMode: string;
  freeTierStatus: string;
  cost: {
    basis: "VERIFIED_EVIDENCE" | "EVIDENCE_EXPIRED" | "UNVERIFIED";
    provenance: string | null;
    upstreamProviderId: string | null;
    officialEvidenceCount: number;
    verifiedAt: string | null;
    expiresAt: string | null;
  };
  /** Shown as usable only after a fresh successful connection check AND an enabled, verified-free offer. */
  freeRoute: { eligible: boolean; blockedBy: string[] };
}

export interface SystemView {
  id: string;
  key: string;
  name: string;
  baseUrl: string;
  systemKind: SystemKind;
  flavor: string | null;
  flavorLabel: string | null;
  /** The platform never confirms what software runs behind a URL; this states how the label was assigned. */
  identity: { basis: "DECLARED" | "LEGACY_PRESET_KEY" | "NONE"; verified: false };
  enabled: boolean;
  hasCredential: boolean;
  connection: { state: ConnectionState; checkedAt: string | null; latencyMs: number | null; errorCode: string | null };
  discovery: { modelCount: number; lastModelSync: string | null };
  cost: { freeRouteEligible: number; enabled: number; unverified: number; total: number };
  assumptions: string[];
}

const FREE_BILLING = new Set(["FREE"]);

export class EcosystemService {
  constructor(
    private readonly reader: EcosystemReader,
    private readonly authorization: EcosystemAuthorizer,
    private readonly now: () => number = Date.now,
  ) {}

  async listSystems(actor: EcosystemActor): Promise<{ items: SystemView[] }> {
    await this.authorize(actor);
    const rows = await this.reader.listConnections(actor);
    return { items: rows.map((row) => this.toSystem(row)) };
  }

  async getSystem(actor: EcosystemActor, id: string): Promise<(SystemView & { models: ModelCostView[] }) | null> {
    await this.authorize(actor);
    const row = await this.reader.getConnection(actor, id);
    if (!row) return null;
    return { ...this.toSystem(row), models: this.modelViews(row) };
  }

  connectionState(row: Pick<EcosystemConnectionRow, "latestHealth">): ConnectionState {
    const health = row.latestHealth;
    if (!health) return "NEVER_TESTED";
    if (!health.available) return "FAILED";
    return this.now() - health.checkedAt.getTime() <= HEALTH_FRESHNESS_MS ? "VERIFIED" : "STALE";
  }

  private toSystem(row: EcosystemConnectionRow): SystemView {
    const system = resolveSystem(row);
    const state = this.connectionState(row);
    const models = this.modelViews(row);
    const assumptions: string[] = [];
    if (system.systemKind === "UNCLASSIFIED") assumptions.push("LOCAL_SERVER_FLAVOR_UNDECLARED");
    if (system.flavor === "freellmapi") assumptions.push("USAGE_ENDPOINT_OPTIONAL_PROBED_ON_REQUEST");
    return {
      id: row.id,
      key: row.key,
      name: row.displayName,
      baseUrl: row.baseUrl,
      systemKind: system.systemKind,
      flavor: system.flavor,
      flavorLabel: system.label,
      identity: { basis: system.basis, verified: false },
      enabled: row.enabled,
      hasCredential: row.hasCredential,
      connection: {
        state,
        checkedAt: row.latestHealth ? row.latestHealth.checkedAt.toISOString() : null,
        latencyMs: row.latestHealth?.latencyMs ?? null,
        errorCode: state === "FAILED" ? row.latestHealth?.errorCode ?? row.lastErrorCode : null,
      },
      discovery: { modelCount: row.models.length, lastModelSync: row.lastModelSync ? row.lastModelSync.toISOString() : null },
      cost: {
        total: models.length,
        enabled: models.filter((model) => model.enabled).length,
        freeRouteEligible: models.filter((model) => model.freeRoute.eligible).length,
        unverified: models.filter((model) => model.cost.basis !== "VERIFIED_EVIDENCE").length,
      },
      assumptions,
    };
  }

  private modelViews(row: EcosystemConnectionRow): ModelCostView[] {
    const system = resolveSystem(row);
    const state = this.connectionState(row);
    return row.models.map((model) => {
      const offer = readProviderOfferMetadata(model.metadata);
      const expired = !!offer?.expiresAt && Date.parse(offer.expiresAt) <= this.now();
      const verified = offer?.verificationState === "VERIFIED" && !expired;
      const officialEvidenceCount = offer ? offer.evidence.filter((item) => item.source !== "COMMUNITY").length : 0;
      const blockedBy: string[] = [];
      if (state !== "VERIFIED") blockedBy.push("CONNECTION_NOT_VERIFIED");
      if (row.status !== "ACTIVE" || !row.enabled) blockedBy.push("PROVIDER_DISABLED");
      if (!model.enabled) blockedBy.push("MODEL_NOT_ENABLED");
      if (!model.privacyApproved) blockedBy.push("PRIVACY_NOT_APPROVED");
      if (model.billingMode === "SELF_HOSTED") {
        if (!system.selfHostedOffersAllowed) blockedBy.push("SELF_HOSTED_CLAIM_NOT_ALLOWED_FOR_THIS_SYSTEM");
      } else if (model.billingMode === "FREE_LIMITED" || model.freeTierStatus === "VERIFIED_LIMITED") {
        blockedBy.push("QUOTA_ENFORCEMENT_UNAVAILABLE");
      } else if (!(FREE_BILLING.has(model.billingMode) && model.freeTierStatus === "VERIFIED_FREE")) {
        blockedBy.push("COST_NOT_VERIFIED_FREE");
      } else if (!verified) {
        blockedBy.push(expired ? "COST_EVIDENCE_EXPIRED" : "COST_EVIDENCE_MISSING");
      }
      return {
        costClass: classifyCost({ billingMode: model.billingMode, freeTierStatus: model.freeTierStatus, evidenceVerified: verified, selfHostedAllowed: system.selfHostedOffersAllowed }),
        modelId: model.modelId,
        displayName: model.displayName,
        enabled: model.enabled,
        visible: model.visible !== false,
        billingMode: model.billingMode,
        freeTierStatus: model.freeTierStatus,
        cost: {
          basis: verified ? "VERIFIED_EVIDENCE" : expired ? "EVIDENCE_EXPIRED" : "UNVERIFIED",
          provenance: offer?.provenance.sourceKind ?? null,
          upstreamProviderId: offer?.provenance.upstreamProviderId ?? null,
          officialEvidenceCount,
          verifiedAt: offer?.verifiedAt ?? null,
          expiresAt: offer?.expiresAt ?? null,
        },
        freeRoute: { eligible: blockedBy.length === 0, blockedBy },
      };
    });
  }

  /** Loopback probe on the API host. Read-only; starts and installs nothing. */
  async detectRuntimes(actor: EcosystemActor, options: Parameters<typeof detectLocalRuntimes>[0] = {}): Promise<{ items: DetectedRuntime[]; scope: "API_HOST_LOOPBACK" }> {
    await this.authorize(actor);
    return { items: await detectLocalRuntimes(options), scope: "API_HOST_LOOPBACK" };
  }

  /** PATH scan on the API host. Never launches an agent on a task. */
  async detectAgents(actor: EcosystemActor, options: Parameters<typeof detectCodingAgents>[0] = {}): Promise<{ items: DetectedAgent[]; scope: "API_HOST_PATH" }> {
    await this.authorize(actor);
    return { items: await detectCodingAgents(options), scope: "API_HOST_PATH" };
  }

  private async authorize(actor: EcosystemActor) {
    await this.authorization.assertPermission(actor.tenantId, actor.userId, "provider.manage");
  }
}
