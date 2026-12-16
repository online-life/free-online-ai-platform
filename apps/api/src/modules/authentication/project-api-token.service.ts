import { createHash, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { withTenantTransaction } from "../../infrastructure/database/transaction";
import { AuditService } from "../audit/audit.service";

/** Token wire format: `fapt_<tenantId>.<secret>`. The tenant id is not secret; it selects the row-level-security scope. */
export const PROJECT_TOKEN_PREFIX = "fapt_";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TOKENS_PER_PROJECT = 25;
const MAX_LIFETIME_DAYS = 365;

export const ProjectTokenCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.number().int().min(1).max(MAX_LIFETIME_DAYS).optional(),
}).strict();

export interface ProjectTokenRecord {
  id: string; tenantId: string; projectId: string; createdBy: string; name: string;
  tokenHash: string; tokenPrefix: string; expiresAt: Date | null; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date;
}

export interface ProjectTokenStore {
  projectExists(tenantId: string, projectId: string): Promise<boolean>;
  countActive(tenantId: string, projectId: string, now: Date): Promise<number>;
  insert(record: Omit<ProjectTokenRecord, "id" | "lastUsedAt" | "revokedAt" | "createdAt">): Promise<ProjectTokenRecord>;
  list(tenantId: string, projectId: string): Promise<ProjectTokenRecord[]>;
  revoke(tenantId: string, projectId: string, tokenId: string, now: Date): Promise<boolean>;
  findByHash(tenantId: string, hash: string): Promise<ProjectTokenRecord | null>;
  touch(tenantId: string, tokenId: string, now: Date): Promise<void>;
}

const pbkdf2Async = promisify(pbkdf2);

/** Runs on the libuv thread pool (about 35 ms of CPU per call); the synchronous variant would block the event loop on every compat request. */
export async function hashProjectToken(token: string): Promise<string> {
  const iterations = 210_000;
  const keyLength = 32;
  const digest = "sha256";
  const parts = token.split(".", 2);
  const tenantScope = parts.length === 2 ? parts[0] : "";
  const salt = createHash("sha256").update(`project-token:${tenantScope}`).digest("hex");
  const derived = (await pbkdf2Async(token, salt, iterations, keyLength, digest)).toString("hex");
  return `pbkdf2_${digest}$${iterations}$${salt}$${derived}`;
}

export function parseProjectToken(value: string): { tenantId: string; token: string } | null {
  if (!value.startsWith(PROJECT_TOKEN_PREFIX) || value.length > 200) return null;
  const rest = value.slice(PROJECT_TOKEN_PREFIX.length);
  const dot = rest.indexOf(".");
  const tenantId = dot > 0 ? rest.slice(0, dot) : "";
  const secret = dot > 0 ? rest.slice(dot + 1) : "";
  if (!UUID.test(tenantId) || secret.length < 32 || !/^[A-Za-z0-9_-]+$/.test(secret)) return null;
  return { tenantId, token: value };
}

export const isProjectToken = (value: string): boolean => value.startsWith(PROJECT_TOKEN_PREFIX);

export function publicToken(record: ProjectTokenRecord) {
  return { id: record.id, name: record.name, prefix: record.tokenPrefix, createdAt: record.createdAt.toISOString(), expiresAt: record.expiresAt?.toISOString() ?? null, lastUsedAt: record.lastUsedAt?.toISOString() ?? null, revokedAt: record.revokedAt?.toISOString() ?? null };
}

export class ProjectApiTokenService {
  constructor(private readonly store: ProjectTokenStore, private readonly clock: () => Date = () => new Date(), private readonly audit?: { record(input: { tenantId: string; projectId?: string; actorUserId?: string; action: string; resourceType: string; resourceId?: string }): Promise<unknown> }) {}

  async create(actor: { tenantId: string; userId: string }, projectId: string, raw: unknown) {
    const input = ProjectTokenCreateSchema.parse(raw);
    if (!(await this.store.projectExists(actor.tenantId, projectId))) throw new Error("PROJECT_NOT_FOUND");
    const now = this.clock();
    if ((await this.store.countActive(actor.tenantId, projectId, now)) >= MAX_TOKENS_PER_PROJECT) throw new Error("PROJECT_TOKEN_LIMIT_REACHED");
    const token = `${PROJECT_TOKEN_PREFIX}${actor.tenantId}.${randomBytes(32).toString("base64url")}`;
    const tokenHash = await hashProjectToken(token);
    const record = await this.store.insert({
      tenantId: actor.tenantId, projectId, createdBy: actor.userId, name: input.name,
      tokenHash, tokenPrefix: token.slice(0, PROJECT_TOKEN_PREFIX.length + 8 + 4),
      expiresAt: input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null,
    });
    await this.audit?.record({ tenantId: actor.tenantId, projectId, actorUserId: actor.userId, action: "PROJECT_API_TOKEN_CREATED", resourceType: "project_api_token", resourceId: record.id });
    return { ...publicToken(record), token };
  }

  async list(actor: { tenantId: string }, projectId: string) { return (await this.store.list(actor.tenantId, projectId)).map(publicToken); }

  async revoke(actor: { tenantId: string; userId: string }, projectId: string, tokenId: string) {
    if (!(await this.store.revoke(actor.tenantId, projectId, tokenId, this.clock()))) throw new Error("PROJECT_TOKEN_NOT_FOUND");
    await this.audit?.record({ tenantId: actor.tenantId, projectId, actorUserId: actor.userId, action: "PROJECT_API_TOKEN_REVOKED", resourceType: "project_api_token", resourceId: tokenId });
  }

  /** Returns the owning scope, or null for anything unknown, revoked, expired or aimed at another project. Never throws on bad input. */
  async verify(value: string, expectedProjectId: string): Promise<{ tenantId: string; projectId: string; userId: string; tokenId: string } | null> {
    const parsed = parseProjectToken(value);
    if (!parsed) return null;
    const hash = await hashProjectToken(parsed.token);
    const record = await this.store.findByHash(parsed.tenantId, hash);
    if (!record) return null;
    const a = Buffer.from(record.tokenHash); const b = Buffer.from(hash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const now = this.clock();
    if (record.revokedAt || (record.expiresAt && record.expiresAt <= now)) return null;
    if (record.tenantId !== parsed.tenantId || record.projectId !== expectedProjectId) return null;
    await this.store.touch(record.tenantId, record.id, now).catch(() => undefined);
    return { tenantId: record.tenantId, projectId: record.projectId, userId: record.createdBy, tokenId: record.id };
  }
}

export class InMemoryProjectTokenStore implements ProjectTokenStore {
  readonly rows: ProjectTokenRecord[] = []; readonly projects = new Set<string>();
  private n = 0;
  async projectExists(t: string, p: string) { return this.projects.has(`${t}/${p}`); }
  async countActive(t: string, p: string, now: Date) { return this.rows.filter((r) => r.tenantId === t && r.projectId === p && !r.revokedAt && (!r.expiresAt || r.expiresAt > now)).length; }
  async insert(r: Omit<ProjectTokenRecord, "id" | "lastUsedAt" | "revokedAt" | "createdAt">) { const row = { ...r, id: `t${++this.n}`, lastUsedAt: null, revokedAt: null, createdAt: new Date() }; this.rows.push(row); return row; }
  async list(t: string, p: string) { return this.rows.filter((r) => r.tenantId === t && r.projectId === p); }
  async revoke(t: string, p: string, id: string, now: Date) { const r = this.rows.find((x) => x.tenantId === t && x.projectId === p && x.id === id && !x.revokedAt); if (!r) return false; r.revokedAt = now; return true; }
  async findByHash(t: string, h: string) { return this.rows.find((r) => r.tenantId === t && r.tokenHash === h) ?? null; }
  async touch(t: string, id: string, now: Date) { const r = this.rows.find((x) => x.tenantId === t && x.id === id); if (r) r.lastUsedAt = now; }
}

export class PrismaProjectTokenStore implements ProjectTokenStore {
  private scope(tenantId: string) { return { tenantId, projectId: "" }; }
  async projectExists(t: string, p: string) { return withTenantTransaction(this.scope(t), async (tx) => !!(await tx.project.findFirst({ where: { id: p, tenantId: t }, select: { id: true } }))); }
  async countActive(t: string, p: string, now: Date) { return withTenantTransaction(this.scope(t), (tx) => tx.projectApiToken.count({ where: { tenantId: t, projectId: p, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } })); }
  async insert(r: Omit<ProjectTokenRecord, "id" | "lastUsedAt" | "revokedAt" | "createdAt">) { return withTenantTransaction(this.scope(r.tenantId), (tx) => tx.projectApiToken.create({ data: r })); }
  async list(t: string, p: string) { return withTenantTransaction(this.scope(t), (tx) => tx.projectApiToken.findMany({ where: { tenantId: t, projectId: p }, orderBy: { createdAt: "desc" }, take: 100 })); }
  async revoke(t: string, p: string, id: string, now: Date) { return withTenantTransaction(this.scope(t), async (tx) => (await tx.projectApiToken.updateMany({ where: { id, tenantId: t, projectId: p, revokedAt: null }, data: { revokedAt: now } })).count > 0); }
  async findByHash(t: string, h: string) { return withTenantTransaction(this.scope(t), (tx) => tx.projectApiToken.findFirst({ where: { tenantId: t, tokenHash: h } })); }
  async touch(t: string, id: string, now: Date) { await withTenantTransaction(this.scope(t), (tx) => tx.projectApiToken.updateMany({ where: { id, tenantId: t }, data: { lastUsedAt: now } })); }
}

export const defaultProjectTokenService = () => new ProjectApiTokenService(new PrismaProjectTokenStore(), () => new Date(), new AuditService());
