// Patches that prove themselves.
//
// In fix mode the agent edits a scratch copy of a repo. This module then runs
// the patched code for real, in a separate Node process, and checks the
// result with an actual handshake (see verify/checks). A patch passes only if
// the hybrid handshake works AND an old, classical-only peer can still
// connect. A patch that keeps classical-only crypto fails.
//
// The patched code is model-written, so it runs in its own process with a
// timeout, in the scratch copy, with Anthropic credentials removed from its
// environment. It can still open local sockets, which the checks need.

import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type CheckKind = "libp2p-noise" | "tls";

export interface VerifySpec {
  kind: CheckKind;
  /** File in the repo that holds the code to check, relative to its root. */
  module: string;
  /** The export that creates the node or server. */
  export: string;
}

export interface CheckResult {
  pass: boolean;
  /** Everything the check printed, parsed: negotiated protocols, errors, versions. */
  details: Record<string, unknown>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const VERIFY_DIR = path.resolve(here, "..", "verify");
const require = createRequire(import.meta.url);

/** True once verify/ has been set up (PR code fetched and npm install run). */
export function verifyReady(): boolean {
  return existsSync(path.join(VERIFY_DIR, "node_modules", "noise-hfs-pr3762", "src", "index.ts"));
}

/**
 * Copy a repo into verify/work so the patched code can find the packages
 * installed in verify/node_modules. Returns the copy's path.
 */
export function makeScratchCopy(repoDir: string, label: string): string {
  const dir = path.join(VERIFY_DIR, "work", `${label}-${Date.now().toString(36)}`);
  mkdirSync(path.dirname(dir), { recursive: true });
  cpSync(repoDir, dir, { recursive: true });
  return dir;
}

export function removeScratchCopy(dir: string): void {
  // Only ever delete inside verify/work.
  const rel = path.relative(path.join(VERIFY_DIR, "work"), dir);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) rmSync(dir, { recursive: true, force: true });
}

/** Run one check on a patched (or unpatched) copy. */
export function runCheck(spec: VerifySpec, workDir: string, timeoutMs = 60_000): Promise<CheckResult> {
  const tsxCli = require.resolve("tsx/cli");
  const script = path.join(VERIFY_DIR, "checks", `${spec.kind}.ts`);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("ANTHROPIC_")) delete env[key];

  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [tsxCli, script, path.join(workDir, spec.module), spec.export],
      { cwd: workDir, env, timeout: timeoutMs },
      (err, stdout, stderr) => {
        const last = stdout.trim().split(/\r?\n/).pop() ?? "";
        try {
          const details = JSON.parse(last) as Record<string, unknown>;
          resolve({ pass: details.pass === true, details });
        } catch {
          // The child crashed before printing its result. Show the first line
          // that names an error, not the Node version line at the end.
          const lines = stderr.trim().split(/\r?\n/);
          const firstError = lines.find((l) => /error/i.test(l)) ?? lines[0] ?? "no output";
          const why = err?.killed ? `timed out after ${timeoutMs / 1000} s` : `crashed: ${firstError.trim()}`;
          resolve({ pass: false, details: { error: why } });
        }
      },
    );
  });
}

/** One line a person can read, for the eval table and the report. */
export function describeCheck(result: CheckResult): string {
  const d = result.details;
  if (d.error) return `check error: ${d.error}`;
  if (d.kind === "libp2p-noise") {
    return `patched to patched: ${d.patchedToPatched}, classical to patched: ${d.classicalToPatched}`;
  }
  if (d.kind === "tls") {
    return `hybrid-only client: ${d.hybridOnlyClient}, classical-only client: ${d.classicalOnlyClient}`;
  }
  return JSON.stringify(d);
}
