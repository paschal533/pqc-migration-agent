// Fetch the unreleased hybrid Noise encrypter from js-libp2p PR 3762, pinned
// to one commit, into vendor/noise-hfs-pr3762. Run this once before
// `npm install` in this folder. Needs git.
//
// The code is MIT or Apache-2.0 (licence files are copied with it). It is
// fetched rather than committed here because it is unreleased and will change.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PR = 3762;
export const COMMIT = "49c402943a2302101a96a82a4c811bb04bbcfc37";
const PKG = "packages/connection-encrypter-noise";

const here = path.dirname(fileURLToPath(import.meta.url));
const dest = path.join(here, "vendor", "noise-hfs-pr3762");
const tmp = mkdtempSync(path.join(os.tmpdir(), "pr3762-"));
const git = (...args) => execFileSync("git", args, { cwd: tmp, stdio: ["ignore", "inherit", "inherit"] });

try {
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/libp2p/js-libp2p");
  git("fetch", "-q", "--depth", "1", "origin", `pull/${PR}/head`);
  const head = execFileSync("git", ["rev-parse", "FETCH_HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
  if (head !== COMMIT) {
    // The PR moved on. Fetch the pinned commit itself so results stay comparable.
    git("fetch", "-q", "--depth", "1", "origin", COMMIT);
  }
  git("-c", "advice.detachedHead=false", "checkout", "-q", COMMIT, "--", PKG);

  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const item of ["src", "LICENSE-MIT", "LICENSE-APACHE"]) {
    cpSync(path.join(tmp, PKG, item), path.join(dest, item), { recursive: true });
  }
  writeFileSync(
    path.join(dest, "package.json"),
    JSON.stringify(
      {
        name: "noise-hfs-pr3762",
        version: "0.0.0-pr3762.49c4029",
        description: `Unreleased: ${PKG} from libp2p/js-libp2p PR ${PR} at commit ${COMMIT}. MIT or Apache-2.0, see the licence files.`,
        type: "module",
        exports: { ".": "./src/index.ts" },
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Fetched PR ${PR} at ${COMMIT.slice(0, 7)} into vendor/noise-hfs-pr3762. Now run npm install here.`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
