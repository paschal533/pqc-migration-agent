#!/usr/bin/env node
// The entry point that runs the CLI.
//
// It lives in its own file on purpose. The first version checked "is this file
// the one being run?" by comparing paths, and on Windows that check never
// matched (C:\... against /C:/...), so the CLI exited without doing anything.
// Keeping the call here means there is nothing to compare.

import { main } from "./cli.js";

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
