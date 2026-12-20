import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The eval fixtures contain files named *.test.ts on purpose. They are
    // sample repos to scan, not tests to run.
    include: ["test/**/*.test.ts"],
  },
});
