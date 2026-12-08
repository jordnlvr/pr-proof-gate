#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadPolicy } from "./policy.js";
import { resolveHeadSha } from "./receipts.js";
import type { ProofPolicy, VerificationResult } from "./types.js";
import { verifyProofBundle, version } from "./verify.js";

const help = `Usage:
  pr-proof-gate verify --head <sha-or-ref> --policy <path> --receipts <dir>
    [--json] [--md <path>] [--html <path>] [--step-summary]
    [--builder-provider <name>] [--now <iso>]
  pr-proof-gate init [--out <dir>]
  pr-proof-gate --help | --version

Exit codes: 0 pass, 1 proof failed, 2 command or input error.
`;

type RenderReport = (result: VerificationResult) => string;

function terminalFallback(result: VerificationResult): string {
  const { summary } = result;
  const lines = [
    `${result.status} ${result.headSha} (${summary.requiredPassed}/${summary.requiredTotal} required checks passed)`,
  ];
  for (const check of result.checks) {
    lines.push(`  ${check.status.toUpperCase()} ${check.ruleName}`);
    for (const { code, message } of check.reasons) lines.push(`    ${code}: ${message}`);
  }
  for (const review of result.reviews) {
    lines.push(`  ${review.status.toUpperCase()} ${review.receipt.reviewer} (${review.receipt.verdict})`);
    for (const { code, message } of review.reasons) lines.push(`    ${code}: ${message}`);
  }
  if (summary.reviewsBlockingFailed && !result.reviews.length) {
    lines.push("  missing-review: An approved review is required for HEAD");
  }
  for (const file of result.invalidFiles) lines.push(`  invalid-receipt: ${file.filePath}: ${file.message}`);
  if (summary.staleReceiptCount) lines.push(`  Stale receipts: ${summary.staleReceiptCount}`);

  return lines.map((line) => line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")).join("\n") + "\n";
}

function markdownFallback(result: VerificationResult): string {
  const details = terminalFallback(result).trimEnd().split("\n").map((line) => `    ${line}`);
  return `## PR Proof Gate — ${result.status}\n\n${details.join("\n")}\n`;
}

function htmlFallback(result: VerificationResult): string {
  const details = terminalFallback(result).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<!doctype html>\n<html lang="en"><meta charset="utf-8"><title>PR Proof Gate</title><body><pre>${details}</pre></body></html>\n`;
}

async function optionalFormatter<T>(specifier: string): Promise<T | undefined> {
  const path = new URL(specifier, import.meta.url);
  // A standalone core build may omit the report modules.
  if (!existsSync(path)) return undefined;
  return await import(path.href) as T;
}

function required(value: string | undefined, flag: string): string {
  if (!value?.trim()) throw new Error(`${flag} requires a value`);
  return value;
}

function writeReport(path: string, report: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, report, "utf8");
}

async function verify(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      head: { type: "string" },
      policy: { type: "string" },
      receipts: { type: "string" },
      json: { type: "boolean" },
      md: { type: "string" },
      html: { type: "string" },
      "step-summary": { type: "boolean" },
      "builder-provider": { type: "string" },
      now: { type: "string" },
    },
  });
  const result = verifyProofBundle({
    headSha: resolveHeadSha(required(values.head, "--head")),
    policy: loadPolicy(required(values.policy, "--policy")),
    receiptsDir: required(values.receipts, "--receipts"),
    now: values.now,
    builderProvider: values["builder-provider"] === undefined
      ? undefined
      : required(values["builder-provider"], "--builder-provider"),
  });

  const stepSummary = values["step-summary"] ? process.env.GITHUB_STEP_SUMMARY : undefined;
  const md = values.md === undefined ? undefined : required(values.md, "--md");
  const html = values.html === undefined ? undefined : required(values.html, "--html");
  const textFormatters = !values.json || md || stepSummary
    ? await optionalFormatter<{
        renderMarkdownReport: RenderReport;
        renderTerminalReport: RenderReport;
      }>("./report-md.js")
    : undefined;

  if (md || stepSummary) {
    const markdown = (textFormatters?.renderMarkdownReport ?? markdownFallback)(result);
    if (md) writeReport(md, markdown);
    if (stepSummary) appendFileSync(stepSummary, `\n${markdown.trimEnd()}\n\n`, "utf8");
  }
  if (html) {
    const formatter = await optionalFormatter<{ renderHtmlReport: RenderReport }>("./report-html.js");
    writeReport(html, (formatter?.renderHtmlReport ?? htmlFallback)(result));
  }
  if (values.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write((textFormatters?.renderTerminalReport ?? terminalFallback)(result).trimEnd() + "\n");
  }
  return result.exitCode;
}

function init(args: string[]): number {
  const { values } = parseArgs({ args, options: { out: { type: "string" } } });
  const out = values.out === undefined ? "." : required(values.out, "--out");
  const path = join(out, "proof-policy.json");
  const policy: ProofPolicy = {
    schemaVersion: 1,
    name: "PR proof policy",
    requiredChecks: [{ name: "test" }, { name: "build" }],
  };
  mkdirSync(out, { recursive: true });
  writeFileSync(path, JSON.stringify(policy, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  process.stdout.write(`Wrote ${path}\n`);
  return 0;
}

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const asksForHelp = rest.length === 0 && (command === "--help" || command === "-h");
  const commandHelp = (command === "verify" || command === "init") && rest.length === 1 && rest[0] === "--help";
  if (asksForHelp || commandHelp) {
    process.stdout.write(help);
    return 0;
  }
  if (rest.length === 0 && (command === "--version" || command === "-v")) {
    process.stdout.write(`${version}\n`);
    return 0;
  }
  if (command === "verify") return await verify(rest);
  if (command === "init") return init(rest);
  throw new Error(command ? `Unknown command '${command}'. See --help.` : "A command is required. See --help.");
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`pr-proof-gate: ${(error as Error).message}\n`);
  process.exitCode = 2;
}
