// Which scanner findings did the agent deal with?
//
// A finding counts as handled when a proposal's line range covers it, or when
// a skip names its exact line. This is checked per finding, not per file, so
// one proposal in a file can't hide the other findings next to it.

import type { Finding } from "./scanner.js";
import type { Collected } from "./tools.js";

export function isHandled(f: Finding, c: Collected): boolean {
  return (
    c.proposals.some((p) => p.file === f.file && f.line >= p.line_start && f.line <= p.line_end) ||
    c.skipped.some((s) => s.file === f.file && s.line === f.line)
  );
}

/** Classical findings (not "pq-already") that nothing handled. */
export function unhandled(findings: Finding[], c: Collected): Finding[] {
  return findings.filter((f) => f.category !== "pq-already" && !isHandled(f, c));
}
