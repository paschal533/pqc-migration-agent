// Patches that prove themselves.
//
// In fix mode the agent edits a scratch copy of a repo. This module then runs
// the patched code for real, in a separate Node process, and checks the
// result with an actual handshake (see verify/checks). A patch passes only if
// the hybrid handshake works AND an old, classical-only peer can still
// connect. A patch that keeps classical-only crypto fails.
//
// The patched code is model-written, so it is bundled first and then run in
// its own process under Node's permission model (see runCheck).

import { execFile } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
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
  /** True when this machine can't run the check (for example OpenSSL older than 3.5). Not a failed patch. */
  unsupported?: boolean;
  /** Everything the check printed, parsed: negotiated protocols, errors, versions. */
  details: Record<string, unknown>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const VERIFY_DIR = path.resolve(here, "..", "verify");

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

/**
 * Run one check on a patched (or unpatched) copy.
 *
 * Two steps. First the check script and the patched file are bundled into one
 * plain JS file with esbuild. If the patch doesn't build (a typo, an import
 * that doesn't exist), the check fails right there. Then the bundle runs in a
 * new Node process under Node's permission model: it may read only the
 * scratch copy, and may not write files or start other processes. So the
 * model-written code can't read the .env file or anything else on the
 * machine. It can still open network sockets, which the handshakes need.
 */
export async function runCheck(spec: VerifySpec, workDir: string, timeoutMs = 60_000): Promise<CheckResult> {
  const bundle = path.join(workDir, ".pqc-check.mjs");
  try {
    const { build } = (await import("esbuild")) as typeof import("esbuild");
    await build({
      entryPoints: [path.join(VERIFY_DIR, "checks", `${spec.kind}.ts`)],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node20",
      outfile: bundle,
      nodePaths: [path.join(VERIFY_DIR, "node_modules")],
      alias: { "@patched": path.join(workDir, spec.module) },
      // Some packages still call require() inside ESM. Give them one.
      banner: { js: "import { createRequire as __pqcRequire } from 'node:module'; const require = __pqcRequire(import.meta.url);" },
      logLevel: "silent",
    });
  } catch (err) {
    const first = (err as { errors?: { text: string }[] }).errors?.[0]?.text ?? String(err);
    return { pass: false, details: { error: `patch doesn't build: ${first}` } };
  }

  if (spec.kind === "tls") {
    copyFileSync(path.join(VERIFY_DIR, "certs", "test-only.key"), path.join(workDir, "server.key"));
    copyFileSync(path.join(VERIFY_DIR, "certs", "test-only.crt"), path.join(workDir, "server.crt"));
  }

  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[key]) env[key] = process.env[key];

  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [permissionFlag(), `--allow-fs-read=${workDir}`, bundle, spec.export],
      { cwd: workDir, env, timeout: timeoutMs },
      (err, stdout, stderr) => {
        const last = stdout.trim().split(/\r?\n/).pop() ?? "";
        try {
          const details = JSON.parse(last) as Record<string, unknown>;
          resolve({ pass: details.pass === true, unsupported: typeof details.unsupported === "string", details });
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

/** Node 20 and early 22 call it --experimental-permission; newer Node calls it --permission. */
export function permissionFlag(version = process.versions.node): string {
  const [major, minor] = version.split(".").map(Number);
  return major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13) ? "--permission" : "--experimental-permission";
}

/** One line a person can read, for the eval table and the report. */
export function describeCheck(result: CheckResult): string {
  const d = result.details;
  if (d.unsupported) return `can't check on this machine: ${d.unsupported}`;
  if (d.error) return `check error: ${d.error}`;
  if (d.kind === "libp2p-noise") {
    return `patched to patched: ${d.patchedToPatched}, classical to patched: ${d.classicalToPatched}`;
  }
  if (d.kind === "tls") {
    return `hybrid-only client: ${d.hybridOnlyClient}, classical-only client: ${d.classicalOnlyClient}`;
  }
  return JSON.stringify(d);
}
