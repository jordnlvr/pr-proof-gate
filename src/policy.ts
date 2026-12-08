import { readFileSync } from "node:fs";
import type { ProofPolicy } from "./types.js";

export class PolicyError extends Error {
  constructor(
    public readonly field: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`${field}: ${message}`, options);
    this.name = "PolicyError";
  }
}

function object(value: unknown, field: string, keys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PolicyError(field, "expected an object");
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw new PolicyError(`${field}.${key}`, "unknown field");
    }
  }
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function optionalString(value: unknown, field: string): void {
  if (value !== undefined && !nonEmptyString(value)) {
    throw new PolicyError(field, "expected a non-empty string");
  }
}

function optionalProducers(value: unknown, field: string): void {
  if (value !== undefined && (!Array.isArray(value) || !value.every(nonEmptyString))) {
    throw new PolicyError(field, "expected an array of non-empty strings");
  }
}

function optionalMaxAge(value: unknown, field: string): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
    throw new PolicyError(field, "expected a positive, finite number of minutes");
  }
}

export function validatePolicy(value: unknown): ProofPolicy {
  const policy = object(value, "policy", [
    "schemaVersion", "name", "requiredChecks", "trustedProducers", "maxAgeMinutes", "requireReview",
  ]);
  if (policy.schemaVersion !== 1) {
    throw new PolicyError("policy.schemaVersion", "expected 1");
  }
  optionalString(policy.name, "policy.name");
  optionalProducers(policy.trustedProducers, "policy.trustedProducers");
  optionalMaxAge(policy.maxAgeMinutes, "policy.maxAgeMinutes");

  if (!Array.isArray(policy.requiredChecks) || policy.requiredChecks.length === 0) {
    throw new PolicyError("policy.requiredChecks", "expected at least one check");
  }
  const names = new Set<string>();
  for (const [index, rawRule] of policy.requiredChecks.entries()) {
    const field = `policy.requiredChecks[${index}]`;
    const rule = object(rawRule, field, ["name", "allowedProducers", "maxAgeMinutes"]);
    if (!nonEmptyString(rule.name)) {
      throw new PolicyError(`${field}.name`, "expected a non-empty string");
    }
    if (names.has(rule.name)) {
      throw new PolicyError(`${field}.name`, `duplicate check '${rule.name}'`);
    }
    names.add(rule.name);
    optionalProducers(rule.allowedProducers, `${field}.allowedProducers`);
    optionalMaxAge(rule.maxAgeMinutes, `${field}.maxAgeMinutes`);
  }

  if (policy.requireReview !== undefined) {
    const review = object(policy.requireReview, "policy.requireReview", [
      "enabled", "advisoryOnly", "requireDistinctProviderFrom", "allowedProducers",
    ]);
    if (typeof review.enabled !== "boolean") {
      throw new PolicyError("policy.requireReview.enabled", "expected a boolean");
    }
    if (review.advisoryOnly !== undefined && typeof review.advisoryOnly !== "boolean") {
      throw new PolicyError("policy.requireReview.advisoryOnly", "expected a boolean");
    }
    optionalString(review.requireDistinctProviderFrom, "policy.requireReview.requireDistinctProviderFrom");
    optionalProducers(review.allowedProducers, "policy.requireReview.allowedProducers");
  }

  return value as ProofPolicy;
}

export function loadPolicy(filePath: string): ProofPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new PolicyError(filePath, (error as Error).message, { cause: error });
  }
  return validatePolicy(raw);
}
