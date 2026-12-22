# Labelling the real-repo eval

`sites.csv` lists 28 places in 8 real open-source repos where the scanner
found classical crypto in code that looks shipped (tests, examples and
scripts are left out by folder name). Each repo is pinned to a commit in
`repos.json`, and the `link` column opens the exact line on GitHub.

The label columns are empty on purpose. They are the answer key, so they
should be filled in by hand by the person who owns the eval, from reading the
code, not by a model.

| Column | Fill in |
|---|---|
| `real_use` | `yes` if this line really uses classical public-key crypto in shipped code, `no` if it is a false hit (a name match, dead code, test-only code the folder split missed) |
| `action` | `propose` if a migration change belongs here, `skip` if it should be left alone (for example a fallback kept for older peers, or code that is already hybrid) |
| `label_category` | `key-exchange` or `signature` (RSA encryption that wraps a key counts as key exchange) |
| `why` | One short reason, in your own words |

Before labelling, pick two repos to hold out and write their names here. Don't
look at the agent's output for them until the rest of the eval is settled, so
they show how it does on code nobody tuned it on.

Held out: (to fill in)

`panva/jose` was left out. It is a JOSE implementation that already ships
ML-DSA, so its classical hits are algorithms the library offers on purpose,
and labelling them would mostly measure the folder split.

To rebuild the sheet (it overwrites the labels), check out each repo at its
commit into one folder, named as in `repos.json`, and run
`npx tsx eval/real/make-sites.ts <folder>`.
