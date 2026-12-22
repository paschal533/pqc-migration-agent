import { describe, expect, it, vi } from "vitest";

describe("cli module", () => {
  it("runs nothing when imported, so tests and the demo can import it safely", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const mod = await import("../src/cli.js");
    expect(typeof mod.main).toBe("function");
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
