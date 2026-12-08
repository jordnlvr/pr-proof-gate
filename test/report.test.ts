import assert from "node:assert/strict";
import test from "node:test";
import { renderHtmlReport } from "../src/report-html.ts";
import { renderMarkdownReport, renderTerminalReport } from "../src/report-md.ts";
import type { CheckReceipt, ReviewEvaluation, VerificationResult } from "../src/types.ts";

const HEAD_SHA = "f9e8d7c0123456789abcdef0123456789abcdef0";
const OLD_SHA = "a1b2c3d0123456789abcdef0123456789abcdef0";
const OBSERVED_AT = "2026-12-08T12:30:00Z";

function passingResult(): VerificationResult {
  const receipt: CheckReceipt = {
    schemaVersion: 1,
    kind: "check",
    id: "test-f9e8d7c",
    name: "npm test",
    headSha: HEAD_SHA,
    producer: "github-actions",
    status: "pass",
    command: "npm test",
    durationMs: 1840,
    exitCode: 0,
    observedAt: OBSERVED_AT,
  };
  return {
    schemaVersion: 1,
    tool: "pr-proof-gate",
    version: "0.1.0",
    headSha: HEAD_SHA,
    policyName: "Merge proof",
    verifiedAt: "2026-12-08T12:32:00Z",
    status: "PASS",
    exitCode: 0,
    summary: {
      requiredTotal: 1,
      requiredPassed: 1,
      requiredFailed: 0,
      reviewsTotal: 0,
      reviewsBlockingFailed: 0,
      staleReceiptCount: 0,
      invalidFileCount: 0,
    },
    checks: [{ ruleName: receipt.name, status: "pass", receipt, filePath: "receipts/test.json", reasons: [] }],
    reviews: [],
    staleReceipts: [],
    invalidFiles: [],
  };
}

function review(provider: string, advisory: boolean): ReviewEvaluation {
  const sameProvider = provider === "OpenAI";
  return {
    receipt: {
      schemaVersion: 1,
      kind: "review",
      id: `${provider}-f9e8d7c`,
      reviewer: `${provider} reviewer`,
      provider,
      headSha: HEAD_SHA,
      producer: "review-job",
      verdict: "approve",
      summary: "Verified the amended diff.",
      observedAt: OBSERVED_AT,
      advisory,
      findings: [{ severity: "note", location: "src/verify.ts", message: "SHA comparison covered." }],
    },
    filePath: "receipts/review.json",
    shaMatches: true,
    trustedProducer: true,
    advisory,
    status: sameProvider ? (advisory ? "warn" : "fail") : "pass",
    reasons: sameProvider ? [{ code: "same-provider-review", message: "Builder and reviewer both used OpenAI." }] : [],
  };
}

test("PASS shows the target and successful receipt evidence", () => {
  const result = passingResult();
  const markdown = renderMarkdownReport(result);
  assert.match(markdown, /\*\*PASS\*\*/);
  assert.ok(markdown.includes(`**f9e8d7c** (\`${HEAD_SHA}\`)`));
  assert.match(markdown, /\| npm test \| \*\*PASS\*\* \| github-actions \| Match \| 1840 ms \/ 0 \|/);
  assert.equal(renderTerminalReport(result), "PASS · HEAD f9e8d7c · 1/1 required checks passed\n");
  const html = renderHtmlReport(result);
  assert.match(html, /class="status pass">PASS/);
  assert.match(html, /<dt>Duration<\/dt><dd>1840 ms/);
  assert.match(html, /<dt>Exit code<\/dt><dd><code>0/);
  assert.doesNotMatch(html, /id="stale"/);
});

test("an amended commit shows both exact stale SHAs and the failure code", () => {
  const result = passingResult();
  result.status = "FAIL";
  result.exitCode = 1;
  Object.assign(result.summary, { requiredPassed: 0, requiredFailed: 1, staleReceiptCount: 1 });
  result.checks = [{
    ruleName: "npm test",
    status: "fail",
    reasons: [{ code: "stale-sha", message: "Rerun npm test on the amended commit." }],
  }];
  result.staleReceipts.push({
    name: "npm test",
    kind: "check",
    filePath: "receipts/test.json",
    expectedSha: HEAD_SHA,
    receiptSha: OLD_SHA,
  });

  const markdown = renderMarkdownReport(result);
  assert.match(markdown, /> \[!WARNING\]/);
  assert.ok(markdown.includes(`Expected HEAD \`${HEAD_SHA}\` · Receipt SHA \`${OLD_SHA}\``));
  assert.match(markdown, /\| npm test \| \*\*FAIL\*\* \| — \| Mismatch \| .*\[stale-sha\]/);
  assert.match(renderTerminalReport(result), /^FAIL[\s\S]*- \[stale-sha\].*expected HEAD f9e8d7c, receipt a1b2c3d/);
  const html = renderHtmlReport(result);
  assert.ok(html.includes(`<dt>Expected HEAD</dt><dd><code>${HEAD_SHA}</code></dd>`));
  assert.ok(html.includes(`<dt>Receipt SHA</dt><dd><code>${OLD_SHA}</code></dd>`));
});

test("a passing receipt from an untrusted producer still shows gate failure", () => {
  const result = passingResult();
  result.status = "FAIL";
  result.exitCode = 1;
  Object.assign(result.summary, { requiredPassed: 0, requiredFailed: 1 });
  const check = result.checks[0];
  check.status = "fail";
  check.receipt!.producer = "untrusted-local-run";
  check.reasons.push({ code: "untrusted-producer", message: "Producer untrusted-local-run is outside the allowlist." });

  assert.match(renderMarkdownReport(result), /\*\*FAIL\*\* \(pass\) \| untrusted-local-run \| Match.*\[untrusted-producer\]/);
  assert.match(renderTerminalReport(result), /- \[untrusted-producer\] npm test.*untrusted-local-run/);
  const html = renderHtmlReport(result);
  assert.match(html, /<dt>Producer<\/dt><dd>untrusted-local-run/);
  assert.match(html, /<code>\[untrusted-producer\]<\/code>/);
});

test("shows independent approval alongside advisory and blocking same-provider reviews", () => {
  const result = passingResult();
  result.reviews.push(review("Anthropic", false), review("OpenAI", true), review("OpenAI", false));
  result.status = "FAIL";
  result.exitCode = 1;
  Object.assign(result.summary, { reviewsTotal: 3, reviewsBlockingFailed: 1 });

  const markdown = renderMarkdownReport(result);
  assert.match(markdown, /Blocking · PASS.*Anthropic reviewer.*approve/);
  assert.match(markdown, /Advisory · WARN.*OpenAI reviewer/);
  assert.match(markdown, /Blocking · FAIL.*OpenAI reviewer/);
  assert.match(markdown, /\[same-provider-review\]/);
  assert.match(markdown, /Blocking review failures\*\* · 1/);
  const terminal = renderTerminalReport(result);
  assert.match(terminal, /Blocking review PASS · Anthropic reviewer \(Anthropic\) · approve/);
  assert.match(terminal, /Advisory review WARN · OpenAI reviewer/);
  assert.match(terminal, /\[same-provider-review\]/);
  const html = renderHtmlReport(result);
  assert.match(html, /Anthropic reviewer.*Blocking/);
  assert.match(html, /OpenAI reviewer.*Advisory/);
  assert.match(html, /<code>src\/verify\.ts<\/code> · SHA comparison covered\./);
});

test("escapes receipt text, flattens forged Markdown, and strips terminal control characters", () => {
  const result = passingResult();
  const payload = `<img src=x onerror="alert('owned')"> & | [link](https://example.test) @someone`;
  const escaped = "&lt;img src=x onerror=&quot;alert(&#39;owned&#39;)&quot;&gt; &amp; |";
  result.status = "FAIL";
  result.exitCode = 1;
  result.policyName = payload;
  Object.assign(result.summary, { requiredPassed: 0, requiredFailed: 1, reviewsTotal: 1, invalidFileCount: 1 });
  result.checks[0].ruleName = `${payload}\n# Forged header`;
  result.checks[0].status = "fail";
  result.checks[0].receipt!.producer = payload;
  result.checks[0].reasons = [{ code: "check-failed", message: payload }];
  const advisory = review("Anthropic", true);
  advisory.receipt.summary = payload;
  advisory.receipt.findings = [{ severity: "warn", location: payload, message: payload }];
  result.reviews.push(advisory);
  result.invalidFiles.push({ filePath: "receipts/broken.json", message: `${payload}\u001b[31m\n::warning::fake` });

  const html = renderHtmlReport(result);
  assert.match(html, /default-src 'none'; style-src 'unsafe-inline'/);
  assert.doesNotMatch(html, /<(?:script|img)\b/i);
  assert.equal(html.split(escaped).length - 1, 8);
  assert.match(html, /Invalid receipt files/);
  const markdown = renderMarkdownReport(result);
  assert.doesNotMatch(markdown, /<img|\[link\]\(|^# Forged header|@someone/m);
  assert.match(markdown, /&#124;.*&#91;link&#93;/);
  assert.match(markdown, /\[invalid-receipt\]/);
  const terminal = renderTerminalReport(result);
  assert.match(terminal, /\[invalid-receipt\] receipts\/broken\.json/);
  assert.doesNotMatch(terminal, /\u001b|^::warning::/m);
});
