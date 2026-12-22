# Walkthrough of one run

This follows `npx tsx src/bin.ts some/repo` from start to finish, file by file.

1. **`src/bin.ts`** just calls `main` in `src/cli.ts`. The first version
   decided whether to run by comparing file paths, and on Windows that check
   never matched, so the CLI quietly did nothing. Splitting the start-up into
   its own file removes the check.

   **`src/cli.ts`** reads the arguments, runs the scanner once for the report,
   creates the Anthropic client and calls `runAgent`. The client is passed in as
   a single function, `createMessage`, which is what makes the agent testable
   with a fake. It also passes `shouldStop`, which ends the run once the
   estimated cost from `src/pricing.ts` passes `--max-dollars`.

2. **`src/agent.ts`** starts a conversation with one user message ("review this
   repository") and a system prompt that states the goal and the rules. Then it
   loops.
   - It sends the whole conversation plus the six tool definitions.
   - Claude replies. The reply is appended to the conversation exactly as it
     came back, thinking blocks included, because the API needs them back
     unchanged.
   - The `stop_reason` decides what happens next. `tool_use` means run tools.
     `end_turn` means Claude is done and its text is the summary. `refusal`,
     `max_tokens` or running out of turns stop the run with a clear status.
   - For `tool_use`, every tool call in that reply runs, and all the results go
     back in one user message. A tool that fails (bad path, bad input) returns
     an error result instead of crashing, so Claude can try again.
   - If the API call itself fails after the SDK's own retries, the loop
     returns `api_error` with everything collected so far and the transcript,
     instead of throwing it all away.
   - Each request sets `cache_control`, so the part of the conversation that
     was already sent is read from the cache on the next turn.

3. **`src/tools.ts`** runs the tools. Every path goes through `resolveInside`,
   which refuses anything outside the repo, first as written and then after
   following symlinks. `read_file` also refuses files that may hold secrets.
   `propose_change` checks the proposal against the real file (the lines
   exist, and the `current_code` lines are really in that range) before it
   records anything. `skip_finding` records a reason. Neither writes to disk.

4. **`src/scanner.ts`** and **`src/rules.ts`** are the non-AI part. Each rule is
   one regex with a category (key exchange or signature), a priority and the
   notes topic that explains it. Comments are stripped first so documentation
   doesn't count.

5. **`src/knowledge/pqc-notes.md`** is what Claude reads through
   `pqc_reference`. It is split by `## topic` headings.

6. **`src/report.ts`** turns the proposals and skips into markdown, key exchange
   first, and lists every scanner finding the agent never dealt with, using
   `src/coverage.ts`. That check is per finding: a proposal covers a finding
   only if its line range includes it, so one proposal can't hide the other
   findings in the same file.

## How the tests work without an API key

`test/fake-client.ts` stands in for `client.beta.messages.create`. Each test
scripts Claude's replies (for example "call scan_crypto and pqc_reference",
then "propose a change", then "done"), runs the real loop and real tools, and
then checks what the agent sent back. That is how the tests prove things like
"all tool results go back in one message" and "a path outside the repo becomes
an error result".

## How the eval works

`eval/run-eval.ts` first does the free part. It runs the scanner on all 15
sample repos and compares against `eval/expected.json`, then scores two
baselines with no AI in them (`src/baselines.ts`): doing nothing, and a rule
that writes a template proposal for every scanner hit. Both go through the
same grader as the agent (`src/score.ts`).

With `--live` it then runs the real agent on each repo. After each case it
scores the result, works out the cost, prints one line and saves a JSON file
with everything, transcript included. So a crash on case 14 still leaves 13
saved cases, and `--resume` picks up from there. A case cut short by an API
error or by the spending limit isn't saved, so a resume runs it again rather
than counting it as a fail.

The grader passes a case only when the required proposals are there and name
a post-quantum primitive, nothing is proposed for files that need no change,
and every scanner finding was either proposed for or skipped. The rule
baseline still passes all 15, which shows these cases are too easy to measure
what Claude adds. That is why a real-repo eval comes next.

## How fix mode works

`eval/run-eval.ts --fix` picks the cases with a `verify` entry in
`eval/expected.json`. For each one it copies the sample repo into
`verify/work` (`makeScratchCopy` in `src/verify.ts`), so the patched code can
find the libp2p packages installed in `verify/node_modules`.

`runAgent` gets a `fix` option. That adds the `write_file` tool, which only
writes existing files in the scratch copy, and a few lines to the system
prompt: apply each change, keep classical fallbacks, only import packages the
environment note names. `propose_change` is still checked against the
original repo, because the scratch copy has changed by then.

After the run, `runCheck` bundles `verify/checks/libp2p-noise.ts` or
`verify/checks/tls.ts` together with the patched file into one JavaScript
file with esbuild (the check imports the patch as `@patched`). If the patch
doesn't build, the case fails there. The bundle then runs in a separate Node
process with `--permission --allow-fs-read=<scratch copy>`, so it can read
nothing outside the copy and can't write files or start processes. The libp2p check builds two
patched nodes and one classical node and dials between them. The TLS check
starts the patched server and connects once with a hybrid-only client and
once with a classical-only client. Each check prints one JSON line, and the
case passes only if both halves hold.
