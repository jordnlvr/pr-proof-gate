import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadPolicy, loadReceipts, PolicyError, resolveHeadSha, validatePolicy, validateReceipt, verifyProofBundle,
} from "../dist/index.js";
import type { CheckReceipt, ProofPolicy, ReviewReceipt, VerificationResult, VerifyProofBundleOptions } from "../dist/index.js";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const policyPath = join(fixtures, "policy.json");
const policy = loadPolicy(policyPath);
const headSha = "def5678a17c9d5e0b2f3a17c9d5e0b2f3a17c9d5";
const oldSha = "abc1234a17c9d5e0b2f3a17c9d5e0b2f3a17c9d5";
const now = "2026-01-02T03:30:00Z";
const good = join(fixtures, "good");
const reviewPolicy: ProofPolicy = {
  ...policy,
  requireReview: { enabled: true, requireDistinctProviderFrom: "openai" },
};

function verify(receiptsDir: string, overrides: Partial<Omit<VerifyProofBundleOptions, "receiptsDir">> = {}) {
  return verifyProofBundle({ headSha, policy, receiptsDir, now, ...overrides });
}

function bundle(t: TestContext, paths: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "pr-proof-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of paths) copyFileSync(join(fixtures, path), join(dir, basename(path)));
  return dir;
}

function readFixture<T>(path: string): T {
  return JSON.parse(readFileSync(join(fixtures, path), "utf8")) as T;
}

function writeJson(dir: string, path: string, data: unknown): void {
  writeFileSync(join(dir, path), JSON.stringify(data));
}

const goodPaths = ["good/test.json", "good/nested/build.json"];
const goodCheck = readFixture<CheckReceipt>("good/test.json");
const goodReview = readFixture<ReviewReceipt>("review/distinct.json");

test("exact HEAD passes and nested receipt paths have deterministic ordering", () => {
  const result = verify(good);
  assert.equal(result.status, "PASS");
  assert.equal(result.exitCode, 0);
  assert.equal(result.verifiedAt, "2026-01-02T03:30:00.000Z");
  assert.deepEqual(result.summary, {
    requiredTotal: 2,
    requiredPassed: 2,
    requiredFailed: 0,
    reviewsTotal: 0,
    reviewsBlockingFailed: 0,
    staleReceiptCount: 0,
    invalidFileCount: 0,
  });
  assert.deepEqual(loadReceipts(good).receipts.map(({ filePath }) => filePath), ["nested/build.json", "test.json"]);
});

test("receipts for the pre-amend SHA fail with an exact mismatch and rerun message", (t) => {
  const dir = bundle(t, ["stale/test.json", "good/nested/build.json"]);
  const result = verify(dir);
  assert.equal(result.exitCode, 1);
  assert.equal(result.checks[0].reasons[0].code, "stale-sha");
  assert.match(result.checks[0].reasons[0].message, /Check 'test'.*abc1234.*HEAD def5678.*amended commit/);
  assert.deepEqual(result.staleReceipts, [
    { filePath: "test.json", name: "test", kind: "check", receiptSha: oldSha, expectedSha: headSha },
  ]);

  writeJson(dir, "current.json", goodCheck);
  assert.equal(verify(dir).exitCode, 0);
});

test("missing, failed, and untrusted checks each fail with the corresponding reason", () => {
  for (const [location, index, code] of [
    ["failed", 1, "missing-check"],
    ["failed", 0, "check-failed"],
    ["untrusted", 0, "untrusted-producer"],
  ] as const) {
    const result = verify(join(fixtures, location));
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.checks[index].reasons.map((reason) => reason.code), [code]);
  }
  assert.match(verify(join(fixtures, "failed")).checks[0].reasons[0].message, /exit code 1/);
});

test("the age limit includes its boundary and rule settings override policy defaults", () => {
  const result = verify(good, { now: new Date("2026-01-02T04:00:00.001Z") });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.checks[0].reasons.map(({ code }) => code), ["expired-receipt"]);
  assert.equal(verify(good, { now: "2026-01-02T04:00:00Z" }).exitCode, 0);

  const override: ProofPolicy = {
    ...policy,
    trustedProducers: [],
    maxAgeMinutes: 1,
    requiredChecks: [{ name: "test", allowedProducers: ["github-actions"], maxAgeMinutes: 30 }],
  };
  assert.equal(verify(good, { policy: override }).exitCode, 0);
});

test("identical copies can coexist and conflicting check receipts fail the gate", (t) => {
  const dir = bundle(t, goodPaths);
  writeJson(dir, "copy.json", { ...goodCheck });
  assert.equal(verify(dir).exitCode, 0);
  writeJson(dir, "copy.json", { ...goodCheck, status: "fail", exitCode: 1 });
  const result = verify(dir);
  assert.equal(result.exitCode, 1);
  assert.ok(result.checks[0].reasons.some(({ code }) => code === "duplicate-check"));
});

test("unique SHA prefixes match in either direction and ambiguous prefixes fail closed", (t) => {
  const shortSha = headSha.slice(0, 7);
  assert.equal(verify(good, { headSha: shortSha.toUpperCase() }).exitCode, 0);
  const dir = bundle(t, goodPaths);
  writeJson(dir, "test.json", { ...goodCheck, headSha: shortSha.toUpperCase() });
  assert.equal(verify(dir).exitCode, 0);

  const collision = { ...goodCheck, id: "another", headSha: headSha.slice(0, -1) + "f" };
  writeJson(dir, "collision.json", collision);
  const exact = verify(dir);
  assert.equal(exact.exitCode, 1);
  assert.equal(exact.staleReceipts.length, 2);
  assert.ok(exact.checks[0].reasons.some(({ message }) => /ambiguous SHA/.test(message)));
  assert.equal(verify(dir, { headSha: shortSha }).exitCode, 1);
  writeJson(dir, "test.json", goodCheck);
  assert.equal(verify(dir).exitCode, 0);
  assert.equal(verify(dir, { headSha: shortSha }).exitCode, 1);
});

test("required review enforces provider independence and approval", (t) => {
  const dir = bundle(t, goodPaths);
  const missing = verify(dir, { policy: reviewPolicy });
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.summary.reviewsBlockingFailed, 1);
  assert.equal(missing.summary.reviewsTotal, 0);

  copyFileSync(join(fixtures, "review", "same.json"), join(dir, "review.json"));
  const same = verify(dir, { policy: reviewPolicy });
  assert.equal(same.exitCode, 1);
  assert.deepEqual(same.reviews[0].reasons.map(({ code }) => code), ["same-provider-review"]);
  writeJson(dir, "review.json", { ...goodReview, provider: undefined });
  assert.equal(verify(dir, { policy: reviewPolicy }).exitCode, 1);

  writeJson(dir, "review.json", goodReview);
  assert.equal(verify(dir, { policy: reviewPolicy }).exitCode, 0);
  assert.equal(verify(dir, { policy: reviewPolicy, builderProvider: "anthropic" }).exitCode, 1);
  writeJson(dir, "review.json", { ...goodReview, verdict: "comment" });
  assert.deepEqual(verify(dir, { policy: reviewPolicy }).reviews[0].reasons.map(({ code }) => code), ["missing-review"]);
});

test("a current request for changes vetoes approval and an advisory policy warns", (t) => {
  const dir = bundle(t, [...goodPaths, "review/distinct.json", "review/request-changes.json"]);
  const result = verify(dir, { policy: reviewPolicy });
  assert.equal(result.exitCode, 1);
  assert.equal(result.summary.reviewsBlockingFailed, 1);
  assert.equal(result.reviews[1].reasons[0].code, "review-changes-requested");

  const advisory = verify(dir, { policy: { ...policy, requireReview: { enabled: true, advisoryOnly: true } } });
  assert.equal(advisory.exitCode, 0);
  assert.equal(advisory.reviews[1].status, "warn");
  assert.equal(advisory.reviews[1].advisory, true);
});

test("stale and untrusted reviews are flagged and cannot supply a required approval", (t) => {
  const dir = bundle(t, goodPaths);
  writeJson(dir, "review.json", { ...goodReview, headSha: oldSha, producer: "other", verdict: "request-changes" });

  const advisory = verify(dir);
  assert.equal(advisory.exitCode, 0);
  assert.equal(advisory.reviews[0].trustedProducer, false);
  assert.equal(advisory.reviews[0].shaMatches, false);
  assert.equal(advisory.staleReceipts[0].kind, "review");
  assert.equal(verify(dir, { policy: reviewPolicy }).exitCode, 1);

  writeJson(dir, "review.json", { ...goodReview, producer: "other" });
  const untrusted = verify(dir, { policy: reviewPolicy });
  assert.equal(untrusted.exitCode, 1);
  assert.equal(untrusted.reviews[0].reasons[0].code, "untrusted-producer");
  const allowOther: ProofPolicy = {
    ...reviewPolicy,
    requireReview: { ...reviewPolicy.requireReview!, allowedProducers: ["other"] },
  };
  assert.equal(verify(dir, { policy: allowOther }).exitCode, 0);
});

test("malformed JSON and structurally invalid receipts fail closed even with passing checks", (t) => {
  const dir = bundle(t, goodPaths);
  mkdirSync(join(dir, "nested"));
  writeFileSync(join(dir, "nested", "bad.json"), "{");
  writeJson(dir, "invalid.json", { ...goodCheck, kind: "unknown" });
  const result = verify(dir);
  assert.equal(result.exitCode, 1);
  assert.equal(result.summary.requiredFailed, 0);
  assert.equal(result.summary.invalidFileCount, 2);
  assert.deepEqual(result.invalidFiles.map(({ filePath }) => filePath), ["invalid.json", "nested/bad.json"]);
  assert.match(result.invalidFiles[0].message, /kind/);
});

test("policy and receipt validation reject invalid required and optional fields", () => {
  for (const [input, field] of [
    [{ ...policy, schemaVersion: 2 }, "policy.schemaVersion"],
    [{ ...policy, requiredChecks: [] }, "policy.requiredChecks"],
    [{ ...policy, maxAgeMinutes: -1 }, "policy.maxAgeMinutes"],
    [{ ...policy, trustedProducers: [""] }, "policy.trustedProducers"],
    [{ ...policy, requiredChecks: [{ name: "test" }, { name: "test" }] }, "policy.requiredChecks[1].name"],
    [{ ...policy, requireReview: { enabled: true, advisoryOnly: "yes" } }, "policy.requireReview.advisoryOnly"],
  ] as const) {
    assert.throws(() => validatePolicy(input), { name: "PolicyError", field });
  }
  assert.ok(new PolicyError("policy", "bad") instanceof Error);
  assert.throws(() => validateReceipt({ ...goodCheck, observedAt: "2026-02-30T03:00:00Z" }), /observedAt/);
  assert.throws(() => validateReceipt({ ...goodCheck, status: "successful" }), /status/);
  assert.throws(() => validateReceipt({ ...goodReview, verdict: "accepted" }), /verdict/);
});

function command(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...options });
  assert.ifError(result.error);
  return result;
}

function verifyArgs(head = headSha, receipts = good, path = policyPath): string[] {
  return ["verify", "--head", head, "--policy", path, "--receipts", receipts, "--now", now, "--json"];
}

test("CLI exit codes and JSON match the verified result and structured input errors", (t) => {
  const passed = command(verifyArgs());
  assert.equal(passed.status, 0, passed.stderr);
  assert.deepEqual(JSON.parse(passed.stdout), verify(good));

  const failed = command(verifyArgs(headSha, join(fixtures, "stale")));
  assert.equal(failed.status, 1, failed.stderr);
  const result: VerificationResult = JSON.parse(failed.stdout);
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks[0].reasons[0].code, "stale-sha");

  const dir = bundle(t);
  writeJson(dir, "bad-policy.json", { schemaVersion: 1, requiredChecks: [] });
  const badPolicy = command(verifyArgs(headSha, good, join(dir, "bad-policy.json")));
  assert.equal(badPolicy.status, 2);
  assert.match(badPolicy.stderr, /policy\.requiredChecks/);
  assert.equal(command(verifyArgs(headSha, join(dir, "missing"))).status, 2);
  assert.equal(command(verifyArgs().map((arg) => arg === now ? "not-a-date" : arg)).status, 2);
  assert.equal(command(["verify", "--bogus"]).status, 2);
});

test("CLI resolves HEAD and rejects receipts after a real git amend", (t) => {
  const dir = bundle(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("-c", "init.defaultBranch=main", "init", "-q");
  const commit = (...args: string[]) => git(
    "-c", "user.name=Proof Gate Test", "-c", "user.email=proof@example.test",
    "commit", "-q", "--allow-empty", "--no-gpg-sign", ...args,
  );
  commit("-m", "Original commit");
  const original = git("rev-parse", "HEAD");
  assert.equal(resolveHeadSha("HEAD", dir), original);
  writeJson(dir, "test.json", { ...goodCheck, headSha: original });
  writeJson(dir, "build.json", { ...readFixture<CheckReceipt>("good/nested/build.json"), headSha: original });
  assert.equal(command(verifyArgs("HEAD", dir), { cwd: dir }).status, 0);

  commit("--amend", "-m", "Amended commit");
  const amended = command(verifyArgs("HEAD", dir), { cwd: dir });
  assert.equal(amended.status, 1, amended.stderr);
  const result: VerificationResult = JSON.parse(amended.stdout);
  assert.equal(result.headSha, git("rev-parse", "HEAD"));
  assert.equal(result.staleReceipts.length, 2);
  assert.equal(result.staleReceipts[0].receiptSha, original);
  assert.equal(command(verifyArgs("no-such-ref", dir), { cwd: dir }).status, 2);
});

test("CLI writes terminal, Markdown, HTML and step-summary reports and accepts a builder provider", (t) => {
  const dir = bundle(t, [...goodPaths, "review/same.json"]);
  const path = join(dir, "input-policy.json");
  const md = join(dir, "report.md");
  const html = join(dir, "report.html");
  const summary = join(dir, "summary.md");
  const receipts = join(dir, "receipts");
  mkdirSync(receipts);
  for (const file of ["test.json", "build.json", "same.json"]) {
    copyFileSync(join(dir, file), join(receipts, file));
  }
  writeJson(dir, "input-policy.json", { ...policy, requireReview: { enabled: true } });
  writeFileSync(summary, "Earlier job summary\n");

  const args = verifyArgs(headSha, receipts, path).filter((arg) => arg !== "--json");
  const rerun = command([...args, "--builder-provider", "openai", "--json"]);
  assert.equal(rerun.status, 1, rerun.stderr);
  assert.equal(JSON.parse(rerun.stdout).reviews[0].reasons[0].code, "same-provider-review");

  const result = command([
    ...args, "--builder-provider", "anthropic", "--md", md, "--html", html, "--step-summary",
  ], { env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS/);
  const markdown = readFileSync(md, "utf8");
  assert.match(markdown, /PASS/);
  assert.match(readFileSync(html, "utf8"), /<!doctype html>/i);
  assert.ok(readFileSync(summary, "utf8").startsWith("Earlier job summary\n"));
  assert.ok(readFileSync(summary, "utf8").includes(markdown.trimEnd()));
});

test("CLI help, version, and init produce usable output without replacing an existing policy", (t) => {
  const dir = bundle(t);
  const help = command(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /pr-proof-gate verify/);
  const pkgVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;
  assert.equal(command(["--version"]).stdout.trim(), pkgVersion);

  const out = join(dir, "new");
  assert.equal(command(["init", "--out", out]).status, 0);
  const path = join(out, "proof-policy.json");
  assert.deepEqual(loadPolicy(path).requiredChecks.map(({ name }) => name), ["test", "build"]);
  const original = readFileSync(path, "utf8");
  assert.equal(command(["init", "--out", out]).status, 2);
  assert.equal(readFileSync(path, "utf8"), original);
});
