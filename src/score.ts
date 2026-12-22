// Scoring for the eval set. Kept apart from the runner so it can be unit tested.

import { unhandled } from "./coverage.js";
import type { Finding } from "./scanner.js";
import type { Collected } from "./tools.js";
import type { VerifySpec } from "./verify.js";

export interface CaseExpectation {
  /** Scanner findings as "ruleId@file:line". */
  scanner: string[];
  /** Each of these needs at least one proposal with this file and category. */
  mustPropose: { file: string; category: "key-exchange" | "signature" }[];
  /** Files the agent may propose for without it counting against it. */
  allowFiles: string[];
  /** True when the right answer is no proposals at all. */
  noChange?: boolean;
  /** When set, fix mode runs the patched code and checks it with a real handshake. */
  verify?: VerifySpec;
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

/** A proposal has to name a post-quantum primitive, not just say "fix this". */
export const NAMES_PQ = /ml[-_]?kem|ml[-_]?dsa|slh[-_]?dsa|mlkem|mldsa|hfs|X25519MLKEM768/i;

/**
 * A case passes when:
 * - every required proposal is there, in the right category, and names a PQ primitive
 * - no proposal touches a file that needs no change
 * - every classical scanner finding was either covered by a proposal or skipped with a reason
 */
export function scoreAgent(result: Collected, expected: CaseExpectation, findings: Finding[] = []): AgentScore {
  const problems: string[] = [];

  if (expected.noChange && result.proposals.length > 0) {
    problems.push(`expected no proposals, got ${result.proposals.length}`);
  }

  for (const need of expected.mustPropose) {
    const matches = result.proposals.filter((p) => p.file === need.file && p.category === need.category);
    if (!matches.length) problems.push(`missing ${need.category} proposal for ${need.file}`);
    else if (!matches.some((p) => NAMES_PQ.test(p.proposed_code + p.migration_notes))) {
      problems.push(`${need.category} proposal for ${need.file} names no post-quantum primitive`);
    }
  }

  const allowed = new Set([...expected.mustPropose.map((m) => m.file), ...expected.allowFiles]);
  for (const p of result.proposals) {
    if (!allowed.has(p.file)) problems.push(`unexpected proposal for ${p.file}:${p.line_start}`);
  }

  for (const f of unhandled(findings, result)) {
    problems.push(`finding not addressed: ${f.ruleId} at ${f.file}:${f.line}`);
  }

  return { pass: problems.length === 0, problems };
}
