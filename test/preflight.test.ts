import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { checkApiAccess } from "../src/preflight.js";

const clientThat = (retrieve: () => Promise<unknown>) => ({ models: { retrieve } }) as unknown as Anthropic;
const saved = process.env.ANTHROPIC_API_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = saved;
});

describe("checkApiAccess", () => {
  it("says clearly when the key is set but empty, before calling anything", async () => {
    process.env.ANTHROPIC_API_KEY = "  ";
    let called = false;
    const client = clientThat(async () => {
      called = true;
    });
    await expect(checkApiAccess(client, "claude-opus-5-5")).rejects.toThrow(/set but empty/);
    expect(called).toBe(false);
  });

  it("turns the SDK's missing-credentials error into plain steps", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const client = clientThat(async () => {
      throw new Error("Could not resolve authentication method. Expected one of apiKey...");
    });
    await expect(checkApiAccess(client, "claude-opus-5-5")).rejects.toThrow(/No API key found.*--env-file=\.env/);
  });

  it("passes when the model lookup works", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    await expect(checkApiAccess(clientThat(async () => ({ id: "claude-opus-5-5" })), "claude-opus-5-5")).resolves.toBeUndefined();
  });
});
