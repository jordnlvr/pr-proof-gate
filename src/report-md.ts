import type { CheckEvaluation, FailureCode, VerificationResult } from "./types.js";

type Reason = { code: FailureCode; message: string };

function printable(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim();
}

function markdown(value: string): string {
  // Entities keep receipt text from changing the table or becoming Markdown, HTML, or mentions.
  return printable(value).replace(/[!"#$&'()*+.:<>@\[\]\\^_`{|}~]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function checkSha(check: CheckEvaluation, headSha: string): string {
  if (check.reasons.some(({ code }) => code === "stale-sha")) return "Mismatch";
  if (!check.receipt) return "—";
  const head = headSha.toLowerCase();
  const receipt = check.receipt.headSha.toLowerCase();
  return head.startsWith(receipt) || receipt.startsWith(head) ? "Match" : "Mismatch";
}

function checkTiming(check: CheckEvaluation): string {
  const { durationMs, exitCode } = check.receipt ?? {};
  const duration = durationMs === undefined ? "—" : `${durationMs} ms`;
  const exit = exitCode === undefined ? "—" : `${exitCode}`;
  return `${duration} / ${exit}`;
}

function markdownReason(reason: Reason): string {
  return `\`[${reason.code}]\` ${markdown(reason.message)}`;
}

export function renderMarkdownReport(result: VerificationResult): string {
  const { status, headSha, policyName, summary, checks, reviews, staleReceipts, invalidFiles } = result;
  const badge = status === "PASS" ? "🟢 **PASS**" : "🔴 **FAIL**";
  const lines = [
    `## PR proof gate · ${badge}`,
    "",
    `Target HEAD **${markdown(headSha.slice(0, 7))}** (\`${markdown(headSha)}\`)`,
    "",
    `${markdown(policyName)} · ${summary.requiredPassed}/${summary.requiredTotal} required checks passed`,
  ];

  if (staleReceipts.length) {
    lines.push("", "> [!WARNING]", "> **Stale receipts** · Expected HEAD and receipt SHA differ.");
    for (const { name, filePath, expectedSha, receiptSha } of staleReceipts) {
      lines.push(`> - **${markdown(name)}** (${markdown(filePath)}) · Expected HEAD \`${markdown(expectedSha)}\` · Receipt SHA \`${markdown(receiptSha)}\``);
    }
  }

  lines.push("", "### Required checks", "",
    "| Check | Status | Producer | SHA | Duration / exit code | Failure reason |",
    "| --- | --- | --- | --- | --- | --- |");
  for (const check of checks) {
    const producer = check.receipt ? markdown(check.receipt.producer) : "—";
    const outcome = check.receipt && check.receipt.status !== check.status ? ` (${check.receipt.status})` : "";
    const reasons = check.reasons.map(markdownReason).join(" · ");
    lines.push(`| ${markdown(check.ruleName)} | **${check.status.toUpperCase()}**${outcome} | ${producer} | ${checkSha(check, headSha)} | ${checkTiming(check)} | ${reasons || "—"} |`);
  }

  lines.push("", "### Reviews", "");
  if (summary.reviewsBlockingFailed) {
    lines.push(`**Blocking review failures** · ${summary.reviewsBlockingFailed}`, "");
  }
  if (!reviews.length) lines.push("No review receipts.");
  for (const review of reviews) {
    const { reviewer, provider, producer, model, verdict, summary: reviewSummary, findings } = review.receipt;
    const identity = [reviewer, provider, model].filter((value) => value !== undefined).map(markdown).join(" / ");
    const mode = review.advisory ? "Advisory" : "Blocking";
    lines.push(`- **${mode} · ${review.status.toUpperCase()}** · ${identity} · ${verdict} · Producer ${markdown(producer)} · ${review.shaMatches ? "SHA match" : "SHA mismatch"}`);
    if (reviewSummary) lines.push(`  - ${markdown(reviewSummary)}`);
    for (const reason of review.reasons) lines.push(`  - ${markdownReason(reason)}`);
    for (const { severity, location, message } of findings ?? []) {
      lines.push(`  - **${severity}**${location ? ` (${markdown(location)})` : ""} · ${markdown(message)}`);
    }
  }

  if (invalidFiles.length) {
    lines.push("", "### Invalid receipt files", "");
    for (const { filePath, message } of invalidFiles) {
      lines.push(`- \`[invalid-receipt]\` **${markdown(filePath)}** · ${markdown(message)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function renderTerminalReport(result: VerificationResult): string {
  const { status, headSha, summary, checks, reviews, staleReceipts, invalidFiles } = result;
  const shortHead = printable(headSha.slice(0, 7));
  const lines = [`${status} · HEAD ${shortHead} · ${summary.requiredPassed}/${summary.requiredTotal} required checks passed`];

  for (const check of checks) {
    for (const { code, message } of check.reasons) {
      lines.push(`- [${code}] ${printable(check.ruleName)} · ${printable(message)}`);
    }
  }
  for (const { name, filePath, expectedSha, receiptSha } of staleReceipts) {
    lines.push(`- [stale-sha] ${printable(name)} · expected HEAD ${printable(expectedSha.slice(0, 7))}, receipt ${printable(receiptSha.slice(0, 7))} · ${printable(filePath)}`);
  }
  if (summary.reviewsBlockingFailed) {
    lines.push(`- Blocking review failures · ${summary.reviewsBlockingFailed}`);
  }
  for (const { receipt, advisory, status: reviewStatus, reasons } of reviews) {
    const provider = receipt.provider ? ` (${printable(receipt.provider)})` : "";
    lines.push(`- ${advisory ? "Advisory" : "Blocking"} review ${reviewStatus.toUpperCase()} · ${printable(receipt.reviewer)}${provider} · ${receipt.verdict}`);
    for (const { code, message } of reasons) lines.push(`  - [${code}] ${printable(message)}`);
  }
  for (const { filePath, message } of invalidFiles) {
    lines.push(`- [invalid-receipt] ${printable(filePath)} · ${printable(message)}`);
  }
  return `${lines.join("\n")}\n`;
}
