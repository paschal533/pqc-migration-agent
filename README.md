# pqc-migration-agent

A small Claude agent that reviews a JavaScript or TypeScript repo for classical
public-key crypto and proposes post-quantum changes (hybrid ML-KEM for key
exchange, ML-DSA for signatures). It reads code and writes a report. It never
edits the repo it reviews.

It grew out of work on hybrid X25519 + ML-KEM-768 Noise handshakes in libp2p,
so it knows libp2p setups well (the Noise encrypter, peer identities) and also
covers common Node crypto (`node:crypto`, WebCrypto, `@noble/curves`,
`tweetnacl`, JWT algorithms and TLS groups).

## Why key exchange first

A quantum computer large enough to run Shor's algorithm would break X25519,
ECDH, RSA, ECDSA and Ed25519. Key exchange is the urgent part because of
harvest-now-decrypt-later. Traffic recorded today can be decrypted later.
Signatures only matter once that computer exists, so they rank second. The
report orders proposals the same way.

## How it works

```
             ┌──────────────────────────────────────────┐
             │                 agent loop               │
 repo ──▶    │  send messages + tools to Claude         │
             │  Claude answers with text or tool calls  │ ──▶ report.md
             │  run the tools, send all results back    │
             │  repeat until Claude stops calling tools │
             └──────────────────────────────────────────┘
```

The loop lives in `src/agent.ts` (about 200 lines with the prompt and comments), written by hand so every step is
visible. Claude has six tools.

| Tool | What it does |
|---|---|
| `scan_crypto` | Runs a plain regex scanner (no AI) and returns candidate findings |
| `list_files` | Lists JS/TS source files, skipping `node_modules` and build output |
| `read_file` | Reads a file with line numbers, 400 lines at most per call |
| `pqc_reference` | Returns one section of `src/knowledge/pqc-notes.md` |
| `propose_change` | Records one proposed change (current code, new code, why, notes, confidence) |
| `skip_finding` | Records why a candidate needs no change (test code, already hybrid, low priority) |

### Design choices

- **Scanner plus model.** The scanner is cheap, fast and predictable, but it
  only matches text. Claude reads the code around each candidate and decides
  what it really is. The scanner also works alone (`--scan-only`) as a
  baseline.
- **Read-only by design.** No tool writes to disk or runs a shell. Every path
  is checked so the model cannot read outside the repo, including through
  symlinks, and files that may hold secrets (`.env`, `*.pem`, `*.key`) are
  refused. `propose_change` refuses files, lines or code that aren't really
  there, so a report never points at something invented.
- **Notes as the source of truth.** The system prompt tells Claude not to name
  packages, APIs or protocol ids that the notes don't give, and to say "check"
  where the notes do. This matters in PQC, where a lot of the work (hybrid
  Noise in js-libp2p, ML-DSA peer IDs) is still in progress and easy to
  hallucinate as released.
- **Strict tool schemas.** Every tool uses `strict: true` with closed schemas,
  so tool inputs always match. The tools still validate their input, so they
  are safe to call from anywhere.
- **Small tool results.** `scan_crypto` returns one short line per finding,
  capped at 150, and says when files were skipped or a limit was hit. Every
  tool result is resent on each later turn, so size matters.
- **One user message for all tool results.** When Claude asks for several
  tools at once, all results go back together. Splitting them teaches the
  model to stop batching.
- **A hand-written loop instead of a framework.** The Anthropic SDK has a Tool
  Runner, and Anthropic also offers Managed Agents and the Agent SDK. This
  project keeps the loop in plain code because it is small, easy to test with a
  fake client, and easy to explain.
- **Model settings.** Defaults to `claude-opus-5-5` with adaptive thinking and
  effort `high` (the model's default is `medium`). It turns on server-side
  refusal fallback, so if a safety classifier declines, the API retries on a
  fallback model inside the same call. `src/agent.ts` handles the extra
  `fallback` block the docs describe. Every request caches the conversation
  so far, so later turns read most of their input from the cache.

## Quick start

Needs Node 20 or later.

```bash
npm install
npm test                                   # offline tests, no API key needed
npx tsx src/bin.ts path/to/repo --scan-only  # scanner only, free
npm run demo                               # offline replay of the agent on a libp2p sample repo
```

For a live run you need an API key from the Claude Console. Put it in a
`.env` file in the project folder (it is git-ignored, and the agent's
`read_file` tool refuses `.env` files):

```
ANTHROPIC_API_KEY=<your key>
```

Then start commands with `npx tsx --env-file=.env`. Before any paid call, the
CLI and the eval look the model up (free) and stop with a plain message if
the key is missing, empty or refused.

```bash
npx tsx --env-file=.env src/bin.ts path/to/repo --verbose --out report.md --max-dollars 2
```

Options are `--model <id>`, `--effort low|medium|high|xhigh|max`, `--out <file>`
and `--max-dollars <n>` (default $5). The run stops once its estimated cost
passes the limit.

On Windows PowerShell, call `npx tsx` directly as above rather than
`npm run ... -- args`, because PowerShell can drop the `--` and npm then
swallows the options. The live run above was done this way on Windows.

```powershell
npx tsx --env-file=.env src/bin.ts C:\path\to\repo --verbose --out report.md --max-dollars 2
```

## Demo

`npm run demo` runs the agent on `eval/cases/libp2p-noise-basic` with Claude's
turns scripted, so it works without a key. The tool calls, their results and
the report are real. Its output is in `docs/demo-offline.txt`. It is not a
recording of a real model run. Use `npm run demo -- --live` for that.

## Eval

`eval/cases` holds 22 small sample repos and `eval/expected.json` says what a
good answer looks like for each one.

- 15 repos with real classical crypto (libp2p Noise under the old and new
  package names, libp2p identities, ECDH, X25519, finite-field DH, RSA key
  transport, Ed25519 signing, WebCrypto, noble, tweetnacl, JWT, JWE ECDH-ES,
  TLS)
- 1 mixed repo where the crypto in the test file can be left alone
- 4 repos where the right answer is no change (symmetric crypto only, code
  that is already hybrid, crypto only in comments, crypto only in tests and a
  dev script)
- 2 repos that need judgment. One is modeled on mscdex/ssh2, where a hybrid
  key exchange is already preferred and the classical code is the fallback
  for older peers. In the other the scanner finds nothing, because the curve
  name comes from config, so only reading the code finds the key exchange.

A case passes when every required proposal is there with the right category
and names a post-quantum primitive, no proposal touches a file that needs no
change, every scanner finding was either proposed for or skipped with a
reason, and the run finishes cleanly. `propose_change` also refuses code that
isn't really in the file.

The eval always scores two baselines with no AI next to the agent, using the
same grader.

Live run on December 22, 2026, with `claude-opus-5-5` at effort `high`,
three trials per case (66 case runs), run on Windows:

| Arm | Passed |
|---|---|
| Scanner exact | 22 of 22 |
| Do nothing | 2 of 22 |
| No-AI rule (template proposal per hit, skip files with PQ code) | 19 of 22 |
| Agent | 66 of 66 (every case passed in all three trials) |

The agent runs cost $3.78 and took 1411 seconds in total (7 to 35 seconds and
3 to 6 turns per case run). An earlier one-trial run the same day also passed
22 of 22 for $1.30, so that's 88 of 88 case runs across the two runs.

What this does and doesn't show. The agent passed the three cases the rule
can't, every time: skipping crypto that only lives in tests and a dev script,
keeping the classical fallbacks in the ssh2-style case, and finding the key
exchange the scanner misses because its curve name comes from config. Three
trials agreeing means the result isn't luck on a single run. But these are 22
small cases we wrote ourselves, so the set is at its ceiling and can't show
where the agent fails. The labelled real-repo eval in `eval/real` is the next
step for that.

```bash
npx tsx eval/run-eval.ts                                   # scanner and baselines, free
npx tsx --env-file=.env eval/run-eval.ts --live --case node-ecdh-session --max-dollars 1
npx tsx --env-file=.env eval/run-eval.ts --live --max-dollars 10
npx tsx --env-file=.env eval/run-eval.ts --live --trials 3 --max-dollars 20
npx tsx --env-file=.env eval/run-eval.ts --live --resume eval/results/<run folder>
```

Live runs save each case to `eval/results/<run>/<case>.trial<N>.json` the
moment it finishes, with the score, cost, time and the full transcript, and
write `summary.md` at the end. A case that hits an API error or the spending
limit is not saved, and `--resume` runs it again while keeping everything
that finished. The limit counts what the whole run has spent so far, resumed
cases included. `--trials N` runs each case N times. `eval/results/` is
git-ignored so transcripts don't get pushed by accident. To publish a run,
add its folder with `git add -f`.

## Patches that prove themselves

The eval above checks what the agent says. Fix mode checks whether its patch
works. The agent gets a scratch copy of the repo and an extra tool,
`write_file`, to apply its change there (the original is never touched).
Then the patched code is run for real, in its own Node process.

| Check | Passes only if |
|---|---|
| libp2p Noise | two patched nodes negotiate the hybrid `/noise-mlkem768-hfs/0.2.0`, and a node that only speaks classical `/noise` can still connect to a patched one |
| TLS | a client offering only `X25519MLKEM768` connects, and a client offering only `X25519` still connects |

Both checks fail the unpatched sample code, which the eval confirms before
every fix-mode run. They also fail the two easy wrong answers: hybrid only
(old peers are locked out) and hybrid listed after classical (peers never
pick it). `test/verify.test.ts` covers each of those.

The hybrid Noise encrypter isn't released yet. The check uses the code from
[js-libp2p PR 3762](https://github.com/libp2p/js-libp2p/pull/3762) pinned at
commit `49c4029`, which `verify/fetch-pr3762.mjs` downloads into
`verify/vendor` (git-ignored, MIT or Apache-2.0). Inside the check it is
installed as `noise-hfs-pr3762`, and the agent is told that.

Set it up once, then run:

```bash
cd verify
node fetch-pr3762.mjs
npm install
cd ..
npx tsx eval/run-eval.ts --fix                                    # unpatched cases must fail, free
npx tsx --env-file=.env eval/run-eval.ts --live --fix --max-dollars 2
```

The patched code is written by a model, so it never runs as is. It is first
bundled with the check into one JavaScript file (a patch that doesn't build
fails right there). That file then runs in a new Node process under Node's
permission model, which lets it read only its scratch copy, and not write
files or start other processes. So it can't read your `.env` or anything else
on the machine. Its environment holds no API key, and it has a 60 second
timeout. Node's permission model doesn't cover the network, so the code can
still open sockets (the handshakes need that). Run fix mode on your own
machine, not on a server.

Live fix-mode runs on December 22, 2026, with `claude-opus-5-5` at effort
`high`, on Windows:

| Case | Runs passed | What the check saw |
|---|---|---|
| libp2p Noise | 2 of 2 | patched nodes negotiated `/noise-mlkem768-hfs/0.2.0`, a classical node still connected over `/noise` |
| TLS | 1 of 1 | a hybrid-only client and a classical-only client both connected |

Each run cost $0.05 to $0.12 and took 19 to 46 seconds. The unpatched
originals failed the same checks for the right reason before each run. The
first libp2p run was on a Node with OpenSSL 3.0, where the TLS check can't
run, so TLS has one run, not two. This is two sample cases with one or two
runs each, so it shows the checks work end to end with model-written
patches, not how often the agent gets a patch right.

`verify/certs` holds a throwaway self-signed certificate and its private
key, committed on purpose so the TLS check can start the sample server. They
were made only for this check, protect nothing, and must never be trusted or
reused anywhere else.

The TLS check needs OpenSSL 3.5 or later in Node (`node -p process.versions.openssl`).
On an older build it reports that it can't check and skips the case rather
than calling the patch a failure, so no paid run is spent on it. The version
test runs before the patched file loads, because a patch that names the hybrid
group can throw while loading on old OpenSSL. Any other error while checking
the unpatched sample also skips the case, since a check that can't run proves
nothing either way.

## AI help

<!-- PASCHAL: one plain line, in your own words, on what Claude built and what you decided, designed and checked. -->

## Limits

- Fix mode checks two cases so far, one libp2p Noise and one TLS. The other
  migrations are still judged only on what the agent says.
- JS and TS only. The scanner matches text, so crypto hidden behind dynamic
  imports or wrappers can be missed. The agent can still find it by reading
  files, but nothing forces it to.
- The notes are short and conservative on purpose. They are a starting point,
  not a full migration guide.
- Proposals are suggestions with context, not patches to apply blindly. Anything
  marked low or medium confidence needs a person to check it.

## Layout

```
src/
  bin.ts          starts the CLI (kept apart so importing cli.ts runs nothing)
  agent.ts        the loop, system prompt and fallback handling
  tools.ts        tool schemas and the code that runs them
  scanner.ts      regex scanner with comment stripping
  rules.ts        the scanner's rule table
  report.ts       markdown report
  score.ts        eval scoring
  baselines.ts    the two no-AI baselines
  coverage.ts     which findings a run dealt with
  pricing.ts      cost estimate per run
  preflight.ts    free API key check before paid runs
  verify.ts       fix mode: scratch copies and running the real checks
  cli.ts          command line entry point
  knowledge/pqc-notes.md
test/             vitest tests with a fake Messages API
eval/             sample repos, expectations and the eval runner
eval/real/        real-repo sites for hand labelling
verify/           the real handshake checks, a throwaway test certificate, and the script that fetches PR 3762
demo/             offline replay and live demo
```

## License

MIT
