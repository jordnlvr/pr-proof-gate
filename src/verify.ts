import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { validatePolicy } from "./policy.js";
import { isCommitSha, isIsoTimestamp, loadReceipts, type LoadedReceipt } from "./receipts.js";
import type {
  CheckEvaluation, CheckReceipt, ProofPolicy, RequiredCheckRule, ReviewEvaluation, ReviewReceipt, VerificationResult,
} from "./types.js";

export const version: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export interface VerifyProofBundleOptions {
  headSha: string;
  policy: ProofPolicy;
  receiptsDir: string;
  now?: Date | string;
  builderProvider?: string;
}

function shaMatcher(head: string, receiptShas: string[]): (sha: string) => boolean {
  const shas = [...new Set([head, ...receiptShas.map((sha) => sha.toLowerCase())])].sort();
  // A shorter SHA alongside one extension represents the same candidate commit.
  const candidates = shas.filter((sha, index) => !shas[index + 1]?.startsWith(sha));
  function unambiguous(prefix: string): boolean {
    const first = candidates.findIndex((sha) => sha.startsWith(prefix));
    return first >= 0 && !candidates[first + 1]?.startsWith(prefix);
  }
  const headIsUnambiguous = unambiguous(head);
  return (sha) => {
    const normalized = sha.toLowerCase();
    return headIsUnambiguous
      && (normalized.startsWith(head) || (head.startsWith(normalized) && unambiguous(normalized)));
  };
}

function staleReason(label: string, receiptSha: string, headSha: string): CheckEvaluation["reasons"][number] {
  const normalized = receiptSha.toLowerCase();
  if (headSha.startsWith(normalized) || normalized.startsWith(headSha)) {
    return {
      code: "stale-sha",
      message: `${label} has an ambiguous SHA match (${receiptSha} and HEAD ${headSha}) — use full commit SHAs`,
    };
  }
  return {
    code: "stale-sha",
    message: `${label} ran on ${receiptSha}, not HEAD ${headSha} — rerun on the amended commit`,
  };
}

function evaluateCheck(
  rule: RequiredCheckRule,
  files: LoadedReceipt<CheckReceipt>[],
  policy: ProofPolicy,
  now: Date,
  headSha: string,
  matchesHead: (sha: string) => boolean,
): CheckEvaluation {
  const label = `Check '${rule.name}'`;
  const matching = files.filter(({ receipt }) => matchesHead(receipt.headSha));
  const first = matching[0];
  if (!first) {
    return {
      ruleName: rule.name,
      status: "fail",
      reasons: files.length
        ? files.map(({ receipt }) => staleReason(label, receipt.headSha, headSha))
        : [{ code: "missing-check", message: `${label} has no receipt` }],
    };
  }

  const { receipt, filePath } = first;
  const reasons: CheckEvaluation["reasons"] = [];
  if (matching.some((file) => !isDeepStrictEqual(file.receipt, receipt))) {
    reasons.push({
      code: "duplicate-check",
      message: `${label} has conflicting receipts for HEAD ${headSha}: ${matching.map((file) => file.filePath).join(", ")}`,
    });
  }

  const allowedProducers = rule.allowedProducers ?? policy.trustedProducers;
  if (allowedProducers && !allowedProducers.includes(receipt.producer)) {
    reasons.push({ code: "untrusted-producer", message: `${label} producer '${receipt.producer}' is not trusted` });
  }
  const maxAgeMinutes = rule.maxAgeMinutes ?? policy.maxAgeMinutes;
  if (maxAgeMinutes !== undefined && (now.getTime() - Date.parse(receipt.observedAt)) / 60_000 > maxAgeMinutes) {
    reasons.push({
      code: "expired-receipt",
      message: `${label} receipt from ${receipt.observedAt} is older than ${maxAgeMinutes} minutes`,
    });
  }
  if (receipt.status !== "pass") {
    const exitCode = receipt.exitCode === undefined ? "" : ` (exit code ${receipt.exitCode})`;
    reasons.push({ code: "check-failed", message: `${label} reported '${receipt.status}'${exitCode}` });
  }

  return { ruleName: rule.name, receipt, filePath, status: reasons.length ? "fail" : "pass", reasons };
}

function evaluateReview(
  { receipt, filePath }: LoadedReceipt<ReviewReceipt>,
  headSha: string,
  shaMatches: boolean,
  allowedProducers: string[] | undefined,
  required: boolean,
  builderProviders: string[],
): ReviewEvaluation {
  const label = `Review from '${receipt.reviewer}'`;
  const trustedProducer = allowedProducers === undefined || allowedProducers.includes(receipt.producer);
  const reasons: ReviewEvaluation["reasons"] = [];

  if (!shaMatches) reasons.push(staleReason(label, receipt.headSha, headSha));
  if (!trustedProducer) {
    reasons.push({ code: "untrusted-producer", message: `${label} producer '${receipt.producer}' is not trusted` });
  }
  if (receipt.verdict === "request-changes") {
    reasons.push({ code: "review-changes-requested", message: `${label} requested changes` });
  }
  if (required && shaMatches && builderProviders.length) {
    const provider = receipt.provider?.trim().toLowerCase();
    if (provider === undefined || builderProviders.includes(provider)) {
      reasons.push({
        code: "same-provider-review",
        message: provider === undefined
          ? `${label} must name its provider to establish independence from the builder`
          : `${label} uses the builder provider '${provider}'`,
      });
    }
  }

  let status: ReviewEvaluation["status"] = "pass";
  if (reasons.length) {
    status = required && shaMatches ? "fail" : "warn";
  } else if (receipt.verdict === "inconclusive") {
    status = "warn";
  }
  return { receipt, filePath, shaMatches, trustedProducer, advisory: !required, status, reasons };
}

export function verifyProofBundle(options: VerifyProofBundleOptions): VerificationResult {
  const policy = validatePolicy(options.policy);
  if (!isCommitSha(options.headSha)) throw new Error("headSha must be a 7–40 character hexadecimal SHA");
  const headSha = options.headSha.toLowerCase();
  const timestamp = options.now ?? new Date();
  const now = isIsoTimestamp(timestamp) ? new Date(timestamp) : timestamp;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error("now must be a valid Date or an ISO 8601 timestamp with a time zone");
  }

  const { receipts, invalidFiles } = loadReceipts(options.receiptsDir);
  const matchesHead = shaMatcher(headSha, receipts.map(({ receipt }) => receipt.headSha));
  const checksByName = new Map<string, LoadedReceipt<CheckReceipt>[]>();
  const staleReceipts: VerificationResult["staleReceipts"] = [];
  const reviews: ReviewEvaluation[] = [];

  const reviewPolicy = policy.requireReview;
  const reviewRequired = reviewPolicy?.enabled === true && !reviewPolicy.advisoryOnly;
  const reviewProducers = reviewPolicy?.allowedProducers ?? policy.trustedProducers;
  const builderProviders = [reviewPolicy?.requireDistinctProviderFrom, options.builderProvider].flatMap(
    (provider) => provider?.trim() ? [provider.trim().toLowerCase()] : [],
  );

  for (const { receipt, filePath } of receipts) {
    const shaMatches = matchesHead(receipt.headSha);
    const name = receipt.kind === "check" ? receipt.name : receipt.reviewer;
    if (!shaMatches) {
      staleReceipts.push({ filePath, kind: receipt.kind, name, receiptSha: receipt.headSha, expectedSha: headSha });
    }
    if (receipt.kind === "check") {
      const group = checksByName.get(name) ?? [];
      group.push({ receipt, filePath });
      checksByName.set(name, group);
    } else {
      reviews.push(evaluateReview({ receipt, filePath }, headSha, shaMatches, reviewProducers, reviewRequired, builderProviders));
    }
  }

  const checks = policy.requiredChecks.map((rule) =>
    evaluateCheck(rule, checksByName.get(rule.name) ?? [], policy, now, headSha, matchesHead),
  );
  const requiredPassed = checks.filter((check) => check.status === "pass").length;
  const requiredFailed = checks.length - requiredPassed;
  let reviewsBlockingFailed = reviews.filter((review) => review.status === "fail").length;
  if (reviewRequired && !reviewsBlockingFailed && !reviews.some(
    ({ receipt, status }) => receipt.verdict === "approve" && status === "pass",
  )) {
    reviewsBlockingFailed = 1;
    const review = reviews.find(({ shaMatches }) => shaMatches) ?? reviews[0];
    if (review) {
      review.status = "fail";
      review.reasons.push({ code: "missing-review", message: `An approved review is required for HEAD ${headSha}` });
    }
  }
  const passed = requiredFailed === 0 && reviewsBlockingFailed === 0 && invalidFiles.length === 0;

  return {
    schemaVersion: 1,
    tool: "pr-proof-gate",
    version,
    headSha,
    policyName: policy.name ?? "Proof policy",
    verifiedAt: now.toISOString(),
    status: passed ? "PASS" : "FAIL",
    exitCode: passed ? 0 : 1,
    summary: {
      requiredTotal: checks.length,
      requiredPassed,
      requiredFailed,
      reviewsTotal: reviews.length,
      reviewsBlockingFailed,
      staleReceiptCount: staleReceipts.length,
      invalidFileCount: invalidFiles.length,
    },
    checks,
    reviews,
    staleReceipts,
    invalidFiles,
  };
}
