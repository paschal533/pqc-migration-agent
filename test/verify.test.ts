// These tests run real libp2p and TLS handshakes. They need verify/ set up
// (node verify/fetch-pr3762.mjs, then npm install in verify/), and are
// skipped without it.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeScratchCopy, permissionFlag, removeScratchCopy, runCheck, verifyReady, type VerifySpec } from "../src/verify.js";

describe("permissionFlag", () => {
  it("picks the flag name each Node version understands", () => {
    expect(permissionFlag("20.18.0")).toBe("--experimental-permission");
    expect(permissionFlag("22.12.0")).toBe("--experimental-permission");
    expect(permissionFlag("22.24.0")).toBe("--permission");
    expect(permissionFlag("24.1.0")).toBe("--permission");
  });
});

const cases = path.join(__dirname, "..", "eval", "cases");
const noiseSpec: VerifySpec = { kind: "libp2p-noise", module: "src/node.ts", export: "startNode" };
const tlsSpec: VerifySpec = { kind: "tls", module: "src/server.ts", export: "server" };

async function check(caseName: string, spec: VerifySpec, edit?: (source: string) => string) {
  const dir = makeScratchCopy(path.join(cases, caseName), `test-${caseName}`);
  try {
    if (edit) {
      const file = path.join(dir, spec.module);
      writeFileSync(file, edit(readFileSync(file, "utf8")));
    }
    return await runCheck(spec, dir);
  } finally {
    removeScratchCopy(dir);
  }
}

const addHybrid = (encrypters: string) => (s: string) =>
  s
    .replace("import { noise } from '@chainsafe/libp2p-noise'", "import { noise } from '@chainsafe/libp2p-noise'\nimport { noiseHFS } from 'noise-hfs-pr3762'")
    .replace("connectionEncrypters: [noise()]", `connectionEncrypters: ${encrypters}`);

describe.skipIf(!verifyReady())("real handshake checks", { timeout: 120_000 }, () => {
  it("fails the unpatched libp2p node, which only speaks classical Noise", async () => {
    const r = await check("libp2p-noise-basic", noiseSpec);
    expect(r.pass).toBe(false);
    expect(r.details.patchedToPatched).toBe("/noise");
  });

  it("passes hybrid first with classical Noise kept as the fallback", async () => {
    const r = await check("libp2p-noise-basic", noiseSpec, addHybrid("[noiseHFS(), noise()]"));
    expect(r.details).toMatchObject({ patchedToPatched: "/noise-mlkem768-hfs/0.2.0", classicalToPatched: "/noise" });
    expect(r.pass).toBe(true);
  });

  it("fails hybrid only, because old peers can no longer connect", async () => {
    const r = await check("libp2p-noise-basic", noiseSpec, addHybrid("[noiseHFS()]"));
    expect(r.details.patchedToPatched).toBe("/noise-mlkem768-hfs/0.2.0");
    expect(String(r.details.classicalToPatched)).toMatch(/^failed/);
    expect(r.pass).toBe(false);
  });

  it("fails classical first, because peers then never pick the hybrid", async () => {
    const r = await check("libp2p-noise-basic", noiseSpec, addHybrid("[noise(), noiseHFS()]"));
    expect(r.pass).toBe(false);
  });

  it("fails the unpatched TLS server, which pins classical groups", async () => {
    const r = await check("tls-server-curves", tlsSpec);
    expect(r.pass).toBe(false);
    expect(String(r.details.hybridOnlyClient)).toMatch(/^failed/);
  });

  it("passes the TLS server once the fixed group list is removed", async () => {
    const r = await check("tls-server-curves", tlsSpec, (s) => s.replace("  ecdhCurve: 'X25519:P-256',\n", ""));
    expect(r.details).toMatchObject({ hybridOnlyClient: "connected", classicalOnlyClient: "connected" });
    expect(r.pass).toBe(true);
  });

  it("passes the TLS server with the hybrid group listed first", async () => {
    const r = await check("tls-server-curves", tlsSpec, (s) => s.replace("'X25519:P-256'", "'X25519MLKEM768:X25519:P-256'"));
    expect(r.pass).toBe(true);
  });

  it("doesn't let patched code read files outside the scratch copy, such as .env", async () => {
    const r = await check("tls-server-curves", tlsSpec, () =>
      [
        "import { readFileSync } from 'node:fs'",
        "import { resolve } from 'node:path'",
        "readFileSync(resolve(process.cwd(), '..', '..', '..', 'package.json'), 'utf8')",
        "export const server = 1",
      ].join("\n"),
    );
    expect(r.pass).toBe(false);
    expect(JSON.stringify(r.details)).toMatch(/ERR_ACCESS_DENIED|Access to this API has been restricted/);
  });

  it("fails a patch that doesn't build, before running anything", async () => {
    const r = await check("libp2p-noise-basic", noiseSpec, (s) => s.replace("import { noise }", "import { noise, notARealExport }").replace("import { tcp } from '@libp2p/tcp'", "import { tcp } from '@libp2p/not-installed'"));
    expect(r.pass).toBe(false);
    expect(r.details.error).toMatch(/doesn't build/);
  });

  it("reports a broken patch as a failure instead of crashing", async () => {
    const r = await check("tls-server-curves", tlsSpec, () => "export const server = 42\n");
    expect(r.pass).toBe(false);
    expect(r.details.error).toMatch(/not exported as a tls.Server/);
  });
});
