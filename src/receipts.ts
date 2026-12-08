import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProofReceipt, VerificationResult } from "./types.js";

export interface LoadedReceipt<T extends ProofReceipt = ProofReceipt> {
  filePath: string;
  receipt: T;
}

export interface ReceiptBundle {
  receipts: LoadedReceipt[];
  invalidFiles: VerificationResult["invalidFiles"];
}

export function isCommitSha(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{7,40}$/i.test(value);
}

export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;

  const day = new Date(`${match[1]}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function expect(condition: boolean, field: string, description: string): void {
  if (!condition) throw new Error(`${field}: expected ${description}`);
}

function onlyFields(value: Record<string, unknown>, fields: string[]): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new Error(`${key}: unknown field`);
  }
}

/** Accepts schemaVersion 1 check and review JSON directly. */
export function validateReceipt(value: unknown): ProofReceipt {
  if (!isObject(value)) throw new Error("receipt: expected an object");
  expect(value.schemaVersion === 1, "schemaVersion", "1");
  expect(value.kind === "check" || value.kind === "review", "kind", "'check' or 'review'");
  expect(hasString(value.id), "id", "a non-empty string");
  expect(isCommitSha(value.headSha), "headSha", "a 7–40 character hexadecimal SHA");
  expect(hasString(value.producer), "producer", "a non-empty string");
  expect(isIsoTimestamp(value.observedAt), "observedAt", "an ISO 8601 timestamp with a time zone");

  const commonFields = ["schemaVersion", "kind", "id", "headSha", "producer", "observedAt"];
  if (value.kind === "check") {
    const optionalStrings = ["command", "artifactUrl", "logExcerpt"];
    onlyFields(value, [...commonFields, "name", "status", ...optionalStrings, "exitCode", "durationMs", "metadata"]);
    expect(hasString(value.name), "name", "a non-empty string");
    expect(["pass", "fail", "error", "skipped"].includes(value.status as string), "status", "'pass', 'fail', 'error', or 'skipped'");
    for (const field of optionalStrings) {
      expect(value[field] === undefined || typeof value[field] === "string", field, "a string");
    }
    expect(value.exitCode === undefined || Number.isSafeInteger(value.exitCode), "exitCode", "an integer");
    const duration = value.durationMs;
    expect(duration === undefined || (typeof duration === "number" && Number.isFinite(duration) && duration >= 0),
      "durationMs", "a non-negative, finite number");
    expect(value.metadata === undefined || (isObject(value.metadata) && Object.values(value.metadata).every(
      (entry) => typeof entry === "boolean" || typeof entry === "string" || Number.isFinite(entry),
    )), "metadata", "an object of strings, booleans, or finite numbers");
  } else {
    onlyFields(value, [...commonFields, "reviewer", "provider", "model", "verdict", "summary", "advisory", "findings"]);
    expect(hasString(value.reviewer), "reviewer", "a non-empty string");
    expect(value.provider === undefined || hasString(value.provider), "provider", "a non-empty string");
    expect(value.model === undefined || hasString(value.model), "model", "a non-empty string");
    expect(hasString(value.summary), "summary", "a non-empty string");
    expect(["approve", "request-changes", "comment", "inconclusive"].includes(value.verdict as string),
      "verdict", "'approve', 'request-changes', 'comment', or 'inconclusive'");
    expect(value.advisory === undefined || typeof value.advisory === "boolean", "advisory", "a boolean");
    if (value.findings !== undefined) {
      if (!Array.isArray(value.findings)) throw new Error("findings: expected an array");
      for (const [index, finding] of value.findings.entries()) {
        const field = `findings[${index}]`;
        if (!isObject(finding)) throw new Error(`${field}: expected an object`);
        onlyFields(finding, ["severity", "location", "message"]);
        expect(["blocker", "warn", "note"].includes(finding.severity as string), `${field}.severity`, "'blocker', 'warn', or 'note'");
        expect(finding.location === undefined || hasString(finding.location), `${field}.location`, "a non-empty string");
        expect(hasString(finding.message), `${field}.message`, "a non-empty string");
      }
    }
  }
  return value as unknown as ProofReceipt;
}

function comparePaths(a: { filePath: string }, b: { filePath: string }): number {
  return a.filePath < b.filePath ? -1 : Number(a.filePath > b.filePath);
}

/** Returns paths relative to receiptsDir with forward slashes on every platform. */
export function loadReceipts(receiptsDir: string): ReceiptBundle {
  const receipts: LoadedReceipt[] = [];
  const invalidFiles: ReceiptBundle["invalidFiles"] = [];
  const directories = [""];
  for (const directory of directories) {
    let entries;
    try {
      entries = readdirSync(join(receiptsDir, directory), { withFileTypes: true });
    } catch (error) {
      if (!directory) {
        throw new Error(`Cannot read receipts directory '${receiptsDir}': ${(error as Error).message}`, { cause: error });
      }
      invalidFiles.push({ filePath: directory, message: (error as Error).message });
      continue;
    }

    for (const entry of entries) {
      const filePath = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directories.push(filePath);
      } else if (entry.name.toLowerCase().endsWith(".json")) {
        try {
          if (!entry.isFile()) throw new Error("expected a regular JSON file");
          const raw: unknown = JSON.parse(readFileSync(join(receiptsDir, filePath), "utf8"));
          receipts.push({ filePath, receipt: validateReceipt(raw) });
        } catch (error) {
          invalidFiles.push({ filePath, message: (error as Error).message });
        }
      }
    }
  }
  return { receipts: receipts.sort(comparePaths), invalidFiles: invalidFiles.sort(comparePaths) };
}

export function resolveHeadSha(headArg: string, cwd = process.cwd()): string {
  if (isCommitSha(headArg)) return headArg.toLowerCase();
  if (!headArg.trim()) throw new Error("--head requires a SHA or Git ref");

  let resolved: string;
  try {
    resolved = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${headArg}^{commit}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error(`Cannot resolve Git ref '${headArg}' to a commit`, { cause: error });
  }
  if (!/^[a-f0-9]{40}$/i.test(resolved)) {
    throw new Error(`Git ref '${headArg}' did not resolve to a 40-character SHA`);
  }
  return resolved.toLowerCase();
}
