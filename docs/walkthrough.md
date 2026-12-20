# Walkthrough of one run

This follows `npm run agent -- some/repo` from start to finish, file by file.

1. **`src/cli.ts`** reads the arguments, runs the scanner once for the report,
   creates the Anthropic client and calls `runAgent`. The client is passed in as
   a single function, `createMessage`, which is what makes the agent testable
   with a fake.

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

3. **`src/tools.ts`** runs the tools. Every path goes through `resolveInside`,
   which refuses anything outside the repo, first as written and then after
   following symlinks. `propose_change` and `skip_finding` only push into an
   in-memory list.

4. **`src/scanner.ts`** and **`src/rules.ts`** are the non-AI part. Each rule is
   one regex with a category (key exchange or signature), a priority and the
   notes topic that explains it. Comments are stripped first so documentation
   doesn't count.

5. **`src/knowledge/pqc-notes.md`** is what Claude reads through
   `pqc_reference`. It is split by `## topic` headings.

6. **`src/report.ts`** turns the proposals and skips into markdown, key exchange
   first, and lists any scanner candidate the agent never dealt with, so gaps
   are visible.

## How the tests work without an API key

`test/fake-client.ts` stands in for `client.beta.messages.create`. Each test
scripts Claude's replies (for example "call scan_crypto and pqc_reference",
then "propose a change", then "done"), runs the real loop and real tools, and
then checks what the agent sent back. That is how the tests prove things like
"all tool results go back in one message" and "a path outside the repo becomes
an error result".

## How the eval works

`eval/run-eval.ts` runs the scanner on all 15 sample repos and compares against
`eval/expected.json`. With `--live` it also runs the real agent on each repo
and scores the proposals with `src/score.ts`. The three no-change repos check
that the agent can say "nothing to do" rather than proposing changes everywhere.
