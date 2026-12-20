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
  symlinks. `propose_change` refuses files that don't exist, so a report never
  points at an invented path.
- **Notes as the source of truth.** The system prompt tells Claude not to name
  packages, APIs or protocol ids that the notes don't give, and to say "check"
  where the notes do. This matters in PQC, where a lot of the work (hybrid
  Noise in js-libp2p, ML-DSA peer IDs) is still in progress and easy to
  hallucinate as released.
- **Strict tool schemas.** Every tool uses `strict: true` with closed schemas,
  so tool inputs always match. The tools still validate their input, so they
  are safe to call from anywhere.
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
  `fallback` block the docs describe.

## Quick start

Needs Node 20 or later.

```bash
npm install
npm test                       # 53 offline tests, no API key needed
npm run scan -- path/to/repo   # scanner only, free
npm run demo                   # offline replay of the agent on a libp2p sample repo
```

For a live run, sign in once with `ant auth login` or set `ANTHROPIC_API_KEY`,
then:

```bash
npm run agent -- path/to/repo --verbose --out report.md
npm run demo -- --live
```

Options are `--model <id>`, `--effort low|medium|high|xhigh|max` and `--out <file>`.

## Demo

`npm run demo` runs the agent on `eval/cases/libp2p-noise-basic` with Claude's
turns scripted, so it works without a key. The tool calls, their results and
the report are real. Its output is in `docs/demo-offline.txt`. It is not a
recording of a real model run. Use `npm run demo -- --live` for that.

## Eval

`eval/cases` holds 15 small sample repos and `eval/expected.json` says what a
good answer looks like for each one.

- 11 repos with real classical crypto (libp2p Noise and identities, ECDH,
  X25519, Ed25519 signing, WebCrypto, noble, tweetnacl, JWT, TLS)
- 1 mixed repo where the crypto in the test file can be left alone
- 3 repos where the right answer is no change (symmetric crypto only, code
  that is already hybrid, and crypto that only appears in comments)

A case passes when every required proposal is there with the right category,
no proposal touches a file that needs no change, and the run finishes cleanly.

```bash
npm run eval                     # scanner only, free
npm run eval -- --live           # also runs the agent on all 15 cases (uses your key)
npm run eval -- --live --case node-ecdh-session
```

| | Result |
|---|---|
| Scanner | 15 of 15 cases exact |
| Agent | Not run live yet |

## Limits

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
  agent.ts        the loop, system prompt and fallback handling
  tools.ts        tool schemas and the code that runs them
  scanner.ts      regex scanner with comment stripping
  rules.ts        the scanner's rule table
  report.ts       markdown report
  score.ts        eval scoring
  cli.ts          command line entry point
  knowledge/pqc-notes.md
test/             vitest tests with a fake Messages API
eval/             sample repos, expectations and the eval runner
demo/             offline replay and live demo
```

## License

MIT
