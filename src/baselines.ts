// Two baselines with no AI in them, scored by the same grader as the agent.
//
// If the agent can't beat the simple rule, the eval isn't measuring anything
// the model adds. On the 15 synthetic cases the rule already scores well,
// which is the honest reason a harder, real-repo eval is needed.

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Finding } from "./scanner.js";
import type { Collected, Proposal } from "./tools.js";

/** Does nothing. The floor. */
export function doNothing(): Collected {
  return { proposals: [], skipped: [] };
}

/**
 * The obvious rule: one templated proposal per file and category for every
 * scanner hit, except files that already contain post-quantum code, which
 * get skipped.
 */
export async function ruleBaseline(root: string, findings: Finding[]): Promise<Collected> {
  const out: Collected = { proposals: [], skipped: [] };
  const files = [...new Set(findings.map((f) => f.file))];

  for (const file of files) {
    const inFile = findings.filter((f) => f.file === file);
    const classical = inFile.filter((f) => f.category !== "pq-already");
    if (inFile.some((f) => f.category === "pq-already")) {
      for (const f of classical) out.skipped.push({ file, line: f.line, reason: "file already has post-quantum code" });
      continue;
    }

    const lines = (await fs.readFile(path.join(root, file), "utf8")).split(/\r?\n/);
    for (const category of ["key-exchange", "signature"] as const) {
      const hits = classical.filter((f) => f.category === category);
      if (!hits.length) continue;
      const proposal: Proposal = {
        file,
        line_start: Math.min(...hits.map((h) => h.line)),
        line_end: Math.max(...hits.map((h) => h.line)),
        category,
        current_code: hits.map((h) => lines[h.line - 1]).join("\n...\n"),
        proposed_code:
          category === "key-exchange"
            ? "// TODO: switch to hybrid X25519 + ML-KEM-768"
            : "// TODO: switch to ML-DSA-65 (or sign with both)",
        explanation: "Templated by the rule baseline.",
        migration_notes: "None. This baseline does not read the code.",
        confidence: "low",
      };
      out.proposals.push(proposal);
    }
  }
  return out;
}
