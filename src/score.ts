// Scoring for the eval set. Kept apart from the runner so it can be unit tested.

import type { Finding } from "./scanner.js";
import type { Proposal, Skipped } from "./tools.js";

export interface CaseExpectation {
  /** Scanner findings as "ruleId@file:line". */
  scanner: string[];
  /** Each of these needs at least one proposal with this file and category. */
  mustPropose: { file: string; category: "key-exchange" | "signature" }[];
  /** Files the agent may propose for without it counting against it. */
  allowFiles: string[];
  /** True when the right answer is no proposals at all. */
  noChange?: boolean;
  note?: string;
}

export interface ScannerScore {
  ok: boolean;
  missing: string[];
  unexpected: string[];
}

export function scoreScanner(findings: Finding[], expected: CaseExpectation): ScannerScore {
  const got = new Set(findings.map((f) => `${f.ruleId}@${f.file}:${f.line}`));
  const want = new Set(expected.scanner);
  const missing = [...want].filter((k) => !got.has(k));
  const unexpected = [...got].filter((k) => !want.has(k));
  return { ok: missing.length === 0 && unexpected.length === 0, missing, unexpected };
}

export interface AgentScore {
  pass: boolean;
  /** One line per problem, empty when the case passes. */
  problems: string[];
}

export function scoreAgent(
  result: { proposals: Proposal[]; skipped: Skipped[] },
  expected: CaseExpectation,
): AgentScore {
  const problems: string[] = [];

  if (expected.noChange && result.proposals.length > 0) {
    problems.push(`expected no proposals, got ${result.proposals.length}`);
  }

  for (const need of expected.mustPropose) {
    const hit = result.proposals.some((p) => p.file === need.file && p.category === need.category);
    if (!hit) problems.push(`missing ${need.category} proposal for ${need.file}`);
  }

  const allowed = new Set([...expected.mustPropose.map((m) => m.file), ...expected.allowFiles]);
  for (const p of result.proposals) {
    if (!allowed.has(p.file)) problems.push(`unexpected proposal for ${p.file}:${p.line_start}`);
  }

  return { pass: problems.length === 0, problems };
}
