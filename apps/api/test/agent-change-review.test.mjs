import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { classifyCommand, reviewPatch, decideApproval } = require("../dist/apps/api/src/modules/agents/agent-change-review.js");
const cats = (c) => classifyCommand(c).categories;

test("commands are classified into the approval categories the directive names", () => {
  assert.ok(cats("rm -rf build").includes("DESTRUCTIVE"));
  assert.ok(cats("git reset --hard HEAD~3").includes("DESTRUCTIVE"));
  assert.ok(cats("curl https://example.com/x").includes("NETWORK"));
  assert.ok(cats("pnpm install").includes("NETWORK"));
  assert.ok(cats("cat .env").includes("CREDENTIAL_ACCESS"));
  assert.ok(cats("cat ~/.ssh/id_rsa").includes("CREDENTIAL_ACCESS"));
  assert.ok(cats("kubectl apply -f prod.yaml").includes("PRODUCTION"));
  assert.ok(cats("psql -c 'drop table users'").includes("DATABASE"));
  assert.ok(cats("pnpm prisma migrate deploy").includes("DATABASE"));
  assert.ok(cats("docker push registry/x").includes("DEPLOY"));
  assert.ok(cats("git push origin main").includes("GIT_PUSH"));
  assert.ok(cats("gh pr merge 12 --squash").includes("PR_MERGE"));
  assert.ok(cats("npm publish").includes("PUBLISH"));
  assert.ok(cats("sudo apt-get install foo").includes("PRIVILEGE"));
  assert.ok(cats("cat /etc/passwd").includes("WORKSPACE_ESCAPE"));
});

test("hard-to-read commands need approval rather than being treated as safe", () => {
  for (const c of ["echo $(curl x)", "eval \"$X\"", "echo aGk= | base64 -d | sh", "python3 -c 'import os'", "x=`id`; $x", "a".repeat(9000)]) {
    assert.ok(cats(c).includes("OBFUSCATED"), c.slice(0, 40));
    assert.equal(classifyCommand(c).requiresApproval, true);
  }
});

test("ordinary local commands do not request approval", () => {
  for (const c of ["ls -la", "pnpm test", "node --test", "git status", "git diff", "cat src/index.ts", "tsc --noEmit"]) assert.deepEqual(cats(c), [], c);
  assert.deepEqual(classifyCommand("").categories, []);
});

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 keep
-old
+new
+more
diff --git a/.env b/.env
new file mode 100644
--- /dev/null
+++ b/.env
@@ -0,0 +1 @@
+API_KEY="abcdefghijklmnop1234"
diff --git a/old.txt b/old.txt
deleted file mode 100644
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -1 +1 @@
-a
+b
diff --git a/apps/api/prisma/migrations/0099_x/migration.sql b/apps/api/prisma/migrations/0099_x/migration.sql
new file mode 100644
--- /dev/null
+++ b/apps/api/prisma/migrations/0099_x/migration.sql
@@ -0,0 +1 @@
+select 1;
diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -1 +1 @@
-x
+y
diff --git a/../../etc/cron.d/x b/../../etc/cron.d/x
new file mode 100644
--- /dev/null
+++ b/../../etc/cron.d/x
@@ -0,0 +1 @@
+* * * * * root x
`;

test("a diff is reviewed in plain language with the right flags and never echoes secret values", () => {
  const r = reviewPatch(DIFF);
  assert.equal(r.totals.files, 7);
  const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
  assert.deepEqual([by["src/a.ts"].added, by["src/a.ts"].removed, by["src/a.ts"].flags], [2, 1, []]);
  assert.ok(by[".env"].flags.includes("SENSITIVE_FILE") && by[".env"].flags.includes("SECRET_LIKE_CONTENT"));
  assert.equal(by["old.txt"].status, "deleted");
  assert.ok(by[".github/workflows/ci.yml"].flags.includes("CI_OR_BUILD_CONFIG"));
  assert.ok(by["apps/api/prisma/migrations/0099_x/migration.sql"].flags.includes("DATABASE_MIGRATION"));
  assert.ok(by["package.json"].flags.includes("DEPENDENCY_CHANGE"));
  assert.ok(by["../../etc/cron.d/x"].flags.includes("PATH_ESCAPES_WORKSPACE"));
  assert.equal(r.requiresApproval, true);
  assert.ok(r.reasons.length >= 6);
  assert.ok(!JSON.stringify(r).includes("abcdefghijklmnop1234"), "secret value must not appear in the review");
});

test("a harmless diff needs no approval; malformed or oversized input is not trusted", () => {
  const clean = reviewPatch("diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-a\n+b\n");
  assert.equal(clean.requiresApproval, false); assert.deepEqual(clean.reasons, []);
  assert.equal(reviewPatch("not a diff at all").requiresApproval, true);
  assert.equal(reviewPatch("").requiresApproval, false);
  const big = reviewPatch("diff --git a/x b/x\n" + "+x\n".repeat(1_000_000));
  assert.equal(big.truncated, true); assert.equal(big.requiresApproval, true);
  const abs = reviewPatch("diff --git a/x b/x\n--- a/x\n+++ b//etc/passwd\n+x\n");
  assert.ok(abs.files[0].flags.includes("PATH_ESCAPES_WORKSPACE") || abs.reasons.some((x) => /outside/.test(x)));
});

test("approval defaults to deny and covers only the categories that were named", () => {
  assert.deepEqual(decideApproval([], []), { allowed: true, pending: [], approved: [] });
  assert.equal(decideApproval(["NETWORK"], []).allowed, false);
  const d = decideApproval(["NETWORK", "GIT_PUSH", "NETWORK"], ["NETWORK"]);
  assert.deepEqual([d.allowed, d.pending, d.approved], [false, ["GIT_PUSH"], ["NETWORK"]]);
  assert.equal(decideApproval(["NETWORK", "GIT_PUSH"], ["NETWORK", "GIT_PUSH", "DEPLOY"]).allowed, true);
});
