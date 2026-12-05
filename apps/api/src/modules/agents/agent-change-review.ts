/**
 * Pure review helpers for coding-agent work. Nothing here runs a process, reads a file or touches the network:
 * they classify what an agent PROPOSES (a command line, a unified diff) so that a person can approve or refuse it
 * before anything is applied. Agent task execution itself is not built; these are the rules it will have to pass.
 *
 * Classification is conservative and heuristic. A command that is not recognised is NOT thereby safe: anything that
 * cannot be read reliably (substitution, eval, piping into a shell, encoded payloads) is flagged OBFUSCATED and needs approval.
 */
export const RISK_CATEGORIES = ["DESTRUCTIVE", "NETWORK", "CREDENTIAL_ACCESS", "PRODUCTION", "DATABASE", "DEPLOY", "GIT_PUSH", "PR_MERGE", "PUBLISH", "PRIVILEGE", "OBFUSCATED", "WORKSPACE_ESCAPE"] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

const MAX_COMMAND_CHARS = 8_000;
const MAX_DIFF_CHARS = 2_000_000;
const MAX_FILES = 500;

const COMMAND_RULES: Array<[RiskCategory, RegExp]> = [
  ["DESTRUCTIVE", /(^|[\s;&|(])(rm\s+(-[a-z]*[rf][a-z]*|--recursive|--force)|rmdir|shred|mkfs[.\w]*|dd\s+[^|;]*of=|truncate\s|git\s+(reset\s+--hard|clean\s+-[a-z]*[fdx]|checkout\s+--\s|branch\s+-D|stash\s+drop)|find\s[^|;]*-delete|chmod\s+-R|chown\s+-R)/i],
  ["NETWORK", /(^|[\s;&|(])(curl|wget|nc|ncat|netcat|ssh|scp|sftp|rsync|ftp|telnet|socat|nmap|git\s+(clone|fetch|pull|ls-remote)|pip3?\s+install|npm\s+(i|install|ci|add)|pnpm\s+(i|install|add)|yarn\s+(add|install)|apt(-get)?\s+install|gem\s+install|cargo\s+install|go\s+(get|install))\b/i],
  ["CREDENTIAL_ACCESS", /(\.env\b|\.npmrc|\.netrc|\.pypirc|id_(rsa|ed25519|ecdsa)|\.ssh\/|\.aws\/|\.kube\/config|\.docker\/config|credentials(\.json)?\b|\bprintenv\b|(^|[\s;&|])env(\s|$)|secret|api[_-]?key|\btoken\b|\.gnupg)/i],
  ["PRODUCTION", /\b(prod|production)\b|kubectl\s+(apply|delete|rollout|scale|exec)|terraform\s+(apply|destroy)|helm\s+(install|upgrade|uninstall)|systemctl\s+(restart|stop|start|enable|disable)/i],
  ["DATABASE", /\b(psql|mysql|mongosh?|redis-cli|sqlite3|pg_restore|pg_dump)\b|prisma\s+(migrate|db\s+(push|execute))|\b(drop|truncate|alter)\s+(table|database|schema)\b|\bdelete\s+from\b/i],
  ["DEPLOY", /\b(docker\s+(push|compose\s+up|run)|vercel|netlify|fly\s+deploy|serverless\s+deploy|wrangler\s+(publish|deploy)|gcloud\s+.*\bdeploy|aws\s+.*\bdeploy|eas\s+(build|submit))\b/i],
  ["GIT_PUSH", /git\s+push\b|git\s+.*--force|gh\s+api\s+.*-X\s+(POST|PUT|PATCH|DELETE)/i],
  ["PR_MERGE", /gh\s+pr\s+(merge|close)|git\s+merge\b|gh\s+api\s+.*\/merge/i],
  ["PUBLISH", /(npm|pnpm|yarn)\s+publish|twine\s+upload|cargo\s+publish|gh\s+release\s+create|git\s+tag\b|docker\s+push|gem\s+push/i],
  ["PRIVILEGE", /(^|[\s;&|(])(sudo|su|doas|pkexec|setcap|chroot|mount|umount|nsenter|unshare)\b|--privileged|--cap-add/i],
  ["OBFUSCATED", /\$\(|`|\beval\b|\bbase64\s+(-d|--decode)|\|\s*(ba|z|da|k)?sh\b|\|\s*sudo\b|\bsource\s+\/dev|<\(|\bexec\s+\d*[<>]|\\x[0-9a-f]{2}|\bpython3?\s+-c\b|\bnode\s+-e\b|\bperl\s+-e\b|\bruby\s+-e\b/i],
  ["WORKSPACE_ESCAPE", /(^|[\s='"])(\/(etc|root|home|var|usr|proc|sys|dev|boot|opt|mnt|run)\b|~\/|\$HOME|\.\.\/)/],
];

export function classifyCommand(command: string): { categories: RiskCategory[]; requiresApproval: boolean } {
  if (typeof command !== "string" || command.length === 0) return { categories: [], requiresApproval: false };
  if (command.length > MAX_COMMAND_CHARS) return { categories: ["OBFUSCATED"], requiresApproval: true };
  const found = new Set<RiskCategory>();
  for (const [category, pattern] of COMMAND_RULES) if (pattern.test(command)) found.add(category);
  const categories = RISK_CATEGORIES.filter((c) => found.has(c));
  return { categories, requiresApproval: categories.length > 0 };
}

export interface ReviewedFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  added: number;
  removed: number;
  flags: Array<"PATH_ESCAPES_WORKSPACE" | "SENSITIVE_FILE" | "SECRET_LIKE_CONTENT" | "CI_OR_BUILD_CONFIG" | "DATABASE_MIGRATION" | "DEPENDENCY_CHANGE" | "BINARY_OR_MODE_CHANGE">;
}
export interface ChangeReview { files: ReviewedFile[]; totals: { files: number; added: number; removed: number }; requiresApproval: boolean; reasons: string[]; summary: string; truncated: boolean }

const SENSITIVE_PATH = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc|id_(rsa|ed25519|ecdsa)(\.pub)?|[^/]*\.(pem|key|p12|pfx|jks|keystore)|credentials(\.json)?|\.git\/(hooks|config)|\.ssh\/.*|\.aws\/.*)$/i;
const CI_PATH = /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.yml|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|Jenkinsfile|\.circleci\/|release\.config\.[a-z]+)/i;
const MIGRATION_PATH = /(^|\/)(migrations?|prisma\/migrations)\//i;
const DEPENDENCY_PATH = /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|go\.(mod|sum)|Cargo\.(toml|lock))$/i;
const SECRET_CONTENT = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{30,}|(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"\s]{12,}['"])/i;

function unquote(p: string): string { return p.replace(/^"|"$/g, "").replace(/\t.*$/, ""); }
function stripPrefix(p: string): string { return p.replace(/^[ab]\//, ""); }
const escapes = (p: string) => p.startsWith("/") || /(^|\/)\.\.(\/|$)/.test(p) || /^[A-Za-z]:[\\/]/.test(p) || p.includes("\0");

/** Parses a unified diff into a human-readable review. Secret values are detected but never copied into the output. */
export function reviewPatch(diff: string): ChangeReview {
  const truncated = diff.length > MAX_DIFF_CHARS;
  const text = truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff;
  const files: ReviewedFile[] = [];
  let current: ReviewedFile | null = null;
  let oldPath = "";
  const flag = (f: ReviewedFile, x: ReviewedFile["flags"][number]) => { if (!f.flags.includes(x)) f.flags.push(x); };
  const classifyPath = (f: ReviewedFile) => {
    if (escapes(f.path)) flag(f, "PATH_ESCAPES_WORKSPACE");
    if (SENSITIVE_PATH.test(f.path)) flag(f, "SENSITIVE_FILE");
    if (CI_PATH.test(f.path)) flag(f, "CI_OR_BUILD_CONFIG");
    if (MIGRATION_PATH.test(f.path)) flag(f, "DATABASE_MIGRATION");
    if (DEPENDENCY_PATH.test(f.path)) flag(f, "DEPENDENCY_CHANGE");
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (files.length >= MAX_FILES) break;
      const m = line.match(/^diff --git (?:"?a\/)?(.+?)"? (?:"?b\/)?(.+?)"?$/);
      const path = m ? stripPrefix(unquote(m[2]!)) : "(unparseable)";
      oldPath = m ? stripPrefix(unquote(m[1]!)) : "";
      current = { path, status: "modified", added: 0, removed: 0, flags: [] };
      files.push(current); classifyPath(current);
      if (oldPath && oldPath !== path) { current.status = "renamed"; if (escapes(oldPath)) flag(current, "PATH_ESCAPES_WORKSPACE"); }
      continue;
    }
    if (!current) continue;
    if (line.startsWith("new file mode")) current.status = "added";
    else if (line.startsWith("deleted file mode")) current.status = "deleted";
    else if (/^(old mode|new mode|Binary files|GIT binary patch)/.test(line)) flag(current, "BINARY_OR_MODE_CHANGE");
    else if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      const target = unquote(line.slice(4));
      if (target !== "/dev/null" && escapes(stripPrefix(target))) flag(current, "PATH_ESCAPES_WORKSPACE");
    } else if (line.startsWith("+")) { current.added++; if (SECRET_CONTENT.test(line)) flag(current, "SECRET_LIKE_CONTENT"); }
    else if (line.startsWith("-")) current.removed++;
  }
  const totals = files.reduce((t, f) => ({ files: t.files + 1, added: t.added + f.added, removed: t.removed + f.removed }), { files: 0, added: 0, removed: 0 });
  const reasons: string[] = [];
  const has = (x: ReviewedFile["flags"][number]) => files.filter((f) => f.flags.includes(x)).map((f) => f.path);
  const note = (x: ReviewedFile["flags"][number], why: string) => { const p = has(x); if (p.length) reasons.push(`${why}: ${p.slice(0, 5).join(", ")}${p.length > 5 ? ` (+${p.length - 5} more)` : ""}`); };
  note("PATH_ESCAPES_WORKSPACE", "Writes outside the workspace");
  note("SENSITIVE_FILE", "Touches credential or git-internal files");
  note("SECRET_LIKE_CONTENT", "Adds content that looks like a secret");
  note("CI_OR_BUILD_CONFIG", "Changes CI, container or build configuration");
  note("DATABASE_MIGRATION", "Changes database migrations");
  note("DEPENDENCY_CHANGE", "Changes dependencies");
  note("BINARY_OR_MODE_CHANGE", "Binary or file-mode change");
  if (files.some((f) => f.status === "deleted")) reasons.push(`Deletes ${files.filter((f) => f.status === "deleted").length} file(s)`);
  if (truncated) reasons.push("Diff exceeds the review size limit and was truncated");
  if (!files.length && diff.trim()) reasons.push("Content is not a recognisable unified diff");
  const summary = files.length
    ? `${totals.files} file(s) changed, +${totals.added} −${totals.removed}. ` + files.slice(0, 20).map((f) => `${f.status} ${f.path}${f.flags.length ? ` [${f.flags.join(", ")}]` : ""}`).join("; ")
    : "No file changes found.";
  return { files, totals, requiresApproval: reasons.length > 0, reasons, summary, truncated };
}

export interface ApprovalDecision { allowed: boolean; pending: RiskCategory[]; approved: RiskCategory[] }

/** Default is deny: every risky category must be approved explicitly, and an approval names the categories it covers. */
export function decideApproval(categories: readonly RiskCategory[], approvedCategories: readonly RiskCategory[]): ApprovalDecision {
  const approved = new Set(approvedCategories);
  const pending = categories.filter((c) => !approved.has(c));
  return { allowed: pending.length === 0, pending: [...new Set(pending)], approved: [...new Set(categories.filter((c) => approved.has(c)))] };
}
