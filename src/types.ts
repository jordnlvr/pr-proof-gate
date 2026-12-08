export type CheckStatus = "pass" | "fail" | "error" | "skipped";
export type ReceiptKind = "check" | "review";
export type ReviewVerdict = "approve" | "request-changes" | "comment" | "inconclusive";

export interface CheckReceipt {
  schemaVersion: 1;
  kind: "check";
  id: string;
  name: string;
  headSha: string;
  producer: string;
  status: CheckStatus;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  observedAt: string;
  artifactUrl?: string;
  logExcerpt?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface ReviewReceipt {
  schemaVersion: 1;
  kind: "review";
  id: string;
  reviewer: string;
  provider?: string;
  model?: string;
  headSha: string;
  producer: string;
  verdict: ReviewVerdict;
  summary: string;
  observedAt: string;
  advisory?: boolean;
  findings?: Array<{
    severity: "blocker" | "warn" | "note";
    location?: string;
    message: string;
  }>;
}

export type ProofReceipt = CheckReceipt | ReviewReceipt;

export interface RequiredCheckRule {
  name: string;
  allowedProducers?: string[];
  maxAgeMinutes?: number;
}

export interface ProofPolicy {
  schemaVersion: 1;
  name?: string;
  requiredChecks: RequiredCheckRule[];
  trustedProducers?: string[];
  maxAgeMinutes?: number;
  requireReview?: {
    enabled: boolean;
    advisoryOnly?: boolean;
    requireDistinctProviderFrom?: string;
    allowedProducers?: string[];
  };
}

export type FailureCode =
  | "missing-check"
  | "check-failed"
  | "stale-sha"
  | "untrusted-producer"
  | "expired-receipt"
  | "duplicate-check"
  | "invalid-receipt"
  | "missing-review"
  | "review-changes-requested"
  | "same-provider-review";

export interface CheckEvaluation {
  ruleName: string;
  status: "pass" | "fail";
  receipt?: CheckReceipt;
  filePath?: string;
  reasons: Array<{ code: FailureCode; message: string }>;
}

export interface ReviewEvaluation {
  receipt: ReviewReceipt;
  filePath: string;
  shaMatches: boolean;
  trustedProducer: boolean;
  advisory: boolean;
  status: "pass" | "warn" | "fail";
  reasons: Array<{ code: FailureCode; message: string }>;
}

export interface VerificationResult {
  schemaVersion: 1;
  tool: "pr-proof-gate";
  version: string;
  headSha: string;
  policyName: string;
  verifiedAt: string;
  status: "PASS" | "FAIL";
  exitCode: 0 | 1;
  summary: {
    requiredTotal: number;
    requiredPassed: number;
    requiredFailed: number;
    reviewsTotal: number;
    reviewsBlockingFailed: number;
    staleReceiptCount: number;
    invalidFileCount: number;
  };
  checks: CheckEvaluation[];
  reviews: ReviewEvaluation[];
  staleReceipts: Array<{
    filePath: string;
    name: string;
    kind: ReceiptKind;
    receiptSha: string;
    expectedSha: string;
  }>;
  invalidFiles: Array<{
    filePath: string;
    message: string;
  }>;
}
