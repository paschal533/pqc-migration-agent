import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanRepo, scanText, stripComments } from "../src/scanner.js";
import { scoreScanner, type CaseExpectation } from "../src/score.js";

const expected: Record<string, CaseExpectation> = JSON.parse(
  readFileSync(path.join(__dirname, "..", "eval", "expected.json"), "utf8"),
);

describe("stripComments", () => {
  it("drops line comments but keeps strings that contain //", () => {
    const state = { inBlock: false };
    expect(stripComments("const u = 'http://x' // noise()", state)).toBe("const u = 'http://x' ");
  });

  it("tracks block comments across lines", () => {
    const state = { inBlock: false };
    expect(stripComments("a /* start", state)).toBe("a ");
    expect(state.inBlock).toBe(true);
    expect(stripComments("noise() still a comment */ b", state)).toBe(" b");
    expect(state.inBlock).toBe(false);
  });
});

describe("scanText", () => {
  it("finds the libp2p Noise encrypter", () => {
    const f = scanText("node.ts", "connectionEncrypters: [noise()],");
    expect(f.map((x) => x.ruleId)).toEqual(["libp2p-noise"]);
    expect(f[0]).toMatchObject({ category: "key-exchange", priority: "high", line: 1 });
  });

  it("ignores crypto that only appears in comments", () => {
    expect(scanText("a.ts", "// crypto.createECDH('prime256v1')\n/* noise() */")).toEqual([]);
  });

  it("does not flag a TLS config that already offers the hybrid group", () => {
    expect(scanText("s.ts", "ecdhCurve: 'X25519MLKEM768:X25519'").map((x) => x.ruleId)).toEqual(["pq-present"]);
    expect(scanText("s.ts", "ecdhCurve: 'X25519'").map((x) => x.ruleId)).toEqual(["tls-ecdh-curve"]);
  });

  it("marks post-quantum code as already present", () => {
    const f = scanText("h.ts", "const r = ml_kem768.encapsulate(pk)");
    expect(f.map((x) => x.category)).toEqual(["pq-already"]);
  });

  it("reports 1-based line numbers", () => {
    const f = scanText("k.ts", "\n\nconst k = generateKeyPairSync('x25519')");
    expect(f[0].line).toBe(3);
  });
});

describe("eval fixtures", () => {
  for (const [name, exp] of Object.entries(expected)) {
    it(`scanner matches expectations for ${name}`, async () => {
      const findings = await scanRepo(path.join(__dirname, "..", "eval", "cases", name));
      expect(scoreScanner(findings, exp)).toEqual({ ok: true, missing: [], unexpected: [] });
    });
  }
});
