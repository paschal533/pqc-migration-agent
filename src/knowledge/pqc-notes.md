# PQC migration notes

These notes are the agent's reference material. The agent reads one section at a
time through the `pqc_reference` tool, so each section starts with `## topic`.
Keep claims here conservative: the agent is told to treat these notes as its
source of truth and to say "check" when the notes say "check".

## hybrid

- NIST published the first post-quantum standards in August 2024. FIPS 203 is
  ML-KEM (key encapsulation), FIPS 204 is ML-DSA (signatures), FIPS 205 is
  SLH-DSA (hash-based signatures).
- Shor's algorithm on a large quantum computer breaks RSA, finite-field DH,
  ECDH, X25519, ECDSA and Ed25519. Symmetric crypto (AES-256, ChaCha20) and hashes
  (SHA-256) are not the priority.
- Key exchange comes first because of harvest-now-decrypt-later. Someone can
  record encrypted traffic today and decrypt it once a quantum computer exists.
- Signatures can only be forged once that computer exists, so they matter most
  for long-lived keys and identities.
- Hybrid key exchange runs X25519 and ML-KEM-768 together and feeds both shared
  secrets into a KDF (for example HKDF over both secrets plus the transcript).
  The result stays safe as long as either primitive holds, which is why hybrid
  is the usual first step rather than replacing X25519 outright.
- If code already combines a classical primitive with ML-KEM or ML-DSA, it is
  already hybrid. Do not propose another change for it.
- Classical code that only runs as a fallback after a hybrid option has been
  offered (for example a list of key exchange methods with the hybrid one
  first) is part of a working migration. Keep it for older peers, and check
  instead that the hybrid option really gets offered on the runtime in use.
- Test fixtures, mocks and local development scripts are not shipped code.
  Skip them with that reason unless they generate keys that real users rely on.

## sizes

| Primitive | Public key | Ciphertext or signature |
|---|---|---|
| X25519 | 32 B | 32 B |
| ML-KEM-768 | 1184 B | 1088 B ciphertext, 32 B shared secret |
| Ed25519 | 32 B | 64 B |
| ML-DSA-44 | 1312 B | 2420 B |
| ML-DSA-65 | 1952 B | 3309 B |
| ML-DSA-87 | 2592 B | 4627 B |
| SLH-DSA-128s | 32 B | 7856 B |

Bigger keys and messages break code that assumes fixed small sizes: length
prefixes, database columns, QR codes, UDP payloads and inline identifiers.

## libp2p-noise

- js-libp2p's usual encrypter is `noise()` from `@libp2p/noise`, which runs
  `Noise_XX_25519_ChaChaPoly_SHA256`. The package used to be
  `@chainsafe/libp2p-noise`, which is now deprecated with the message
  "Replaced by @libp2p/noise". The X25519 exchange is exposed to
  harvest-now-decrypt-later.
- The hybrid option is a Noise handshake with the HFS extension (the `XXhfs`
  pattern, which adds the `e1` and `ekem1` tokens) using X25519 plus
  ML-KEM-768. A NoiseHFS implementation is merged in nim-libp2p, with work in
  progress for js-libp2p, py-libp2p and the libp2p specs
  (https://github.com/libp2p/specs/pull/727).
- For js-libp2p the code is in two open pull requests: the XXhfs handshake
  state (https://github.com/libp2p/js-libp2p/pull/3761) and the `noiseHFS()`
  connection encrypter (https://github.com/libp2p/js-libp2p/pull/3762), which
  uses the protocol id `/noise-mlkem768-hfs/0.2.0`. Neither is released on npm
  as of December 2026, so both the import and the protocol id are provisional.
  A proposal can name `noiseHFS()` but must say it is unreleased and that the
  import path will change once it ships.
- Migration shape in js-libp2p: list the hybrid encrypter first in
  `connectionEncrypters` and keep `noise()` after it. libp2p negotiates the
  first encrypter both peers support, so upgraded peers get hybrid and older
  peers still connect.
- Cost: the handshake grows by about 2.3 KB (ML-KEM public key plus
  ciphertext). Interop results across js, py, nim and rust showed this is fine
  on normal networks.

## libp2p-identity

- A libp2p peer ID is derived from the peer's public key. Ed25519 keys are small
  enough to inline in an identity multihash. An ML-DSA-65 public key (1952 B) is
  not, so a PQ peer ID must be a sha256 multihash of the key, and the full key
  has to travel during the handshake.
- ML-DSA peer identities are proposed across several libp2p implementations
  but are not in released js-libp2p as far as these notes know. Check before
  naming an API.
- Proposal shape for now: keep Ed25519 working, move the key type into config
  so it can change later, and stop assuming peer IDs or public keys are short.
  Priority is below Noise because forging needs a quantum computer at the time
  of the attack.
- RSA and secp256k1 identities are legacy in js-libp2p. Moving them to Ed25519
  today, with config ready for ML-DSA later, is a fair proposal.

## node-key-exchange

- Covers ECDH (P-256 and friends), X25519 through `node:crypto` or WebCrypto,
  tweetnacl `nacl.box`, and `@noble/curves` x25519.
- Covers finite-field DH too (`createDiffieHellman`, `getDiffieHellman`).
- Replacement: hybrid X25519 plus ML-KEM-768. In JS, `@noble/post-quantum`
  (0.8.0) ships a ready-made hybrid, `ml_kem768_x25519` from
  `@noble/post-quantum/hybrid.js`, which implements X-Wing. Prefer it to
  combining the two secrets by hand: the combiner is where hand-made hybrids
  usually go wrong. Its README says the library is self-audited, not
  independently audited.
- For plain ML-KEM, `ml_kem768` has `keygen()`, `encapsulate(publicKey)` which
  returns `{ cipherText, sharedSecret }`, and `decapsulate(cipherText, secretKey)`.
- Node 22 does not have ML-KEM in `node:crypto`, even when built with OpenSSL
  3.5 (`generateKeyPairSync('ml-kem-768')` is rejected). Check the project's
  Node version before relying on `node:crypto` for it.
- Noble packages changed import paths between major versions (v2 uses `.js`
  subpaths like `@noble/post-quantum/ml-kem.js`). Check the installed version.
- Sketch with the ready-made hybrid (check the installed version's README for
  the exact method names):

```ts
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";

// Receiver, once: publish publicKey (1216 bytes), keep secretKey.
const { publicKey, secretKey } = ml_kem768_x25519.keygen();
// Sender: one call gives the shared secret and the ciphertext to send.
const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey);
// Receiver: recovers the same shared secret.
const same = ml_kem768_x25519.decapsulate(cipherText, secretKey);
```

- The protocol changes too: the peer now has to send `cipherText`, and both
  sides need the bigger public key. Call that out in the migration note.

## key-transport

- Covers RSA encryption used to wrap or send a key: `publicEncrypt` and
  `privateDecrypt` in `node:crypto`, and RSA-OAEP in WebCrypto.
- This is key exchange in all but name. Anyone who records the wrapped key can
  unwrap it later with a quantum computer, so it has the same priority as ECDH.
- Replacement: a KEM. Encapsulate to the recipient's ML-KEM-768 (or hybrid
  `ml_kem768_x25519`) public key and use the shared secret, or a key derived
  from it, as the session key. Nothing is "encrypted" with the public key any
  more, so the code changes shape: the sender gets back a ciphertext and a
  secret, and sends the ciphertext.
- The recipient needs a new key pair, so this is a key rollout as well as a
  code change.

## node-signatures

- Covers Ed25519, ECDSA and RSA through `node:crypto` (`generateKeyPair`,
  `createSign`, `crypto.sign`), WebCrypto, tweetnacl `nacl.sign` and
  `@noble/curves`.
- General replacement: ML-DSA-65 (FIPS 204). `@noble/post-quantum` provides
  `ml_dsa65` with `keygen`, `sign` and `verify`. The argument order of `sign`
  changed between major versions, so check the installed version's README.
- SLH-DSA (FIPS 205) is the conservative hash-based choice, with tiny keys but
  large signatures. Good for rare, high-value signatures such as release signing.
- During the transition, sign with both the classical key and ML-DSA and
  verify both (a composite or dual signature), so old verifiers keep working.
- Check storage and wire formats for the bigger keys and signatures (see sizes).

## jwt

- RFC 9964 (Proposed Standard, May 2026) defines ML-DSA for JOSE and COSE.
  Library support varies, so check the project's JOSE library before naming an
  algorithm identifier.
- For signed JWTs: keep the current algorithm, move the algorithm choice to
  one config value so it can change, and keep tokens short-lived. Forging
  needs a quantum computer at the time of use, so this is low priority.
- JWE with `ECDH-ES` (and `ECDH-ES+A256KW` and friends) is different. It is key
  agreement, so encrypted tokens are exposed to harvest-now-decrypt-later.
  Treat it as key exchange, and say a PQ JOSE key-agreement algorithm has to be
  supported by the library before it can be switched.

## tls

- TLS 1.3 has a standard hybrid group, `X25519MLKEM768`, supported by OpenSSL 3.5
  and later and by major browsers.
- In Node, `ecdhCurve` sets the groups a TLS server or client offers. A fixed
  list such as `'X25519:P-256'` turns the hybrid group off even when OpenSSL
  supports it.
- Often the best fix is to delete the `ecdhCurve` line so OpenSSL's defaults
  apply. Recent OpenSSL (3.5 and later) puts `X25519MLKEM768` in its default
  groups. If the project must keep an explicit list, put `X25519MLKEM768` first
  and the classical groups after it for older clients.
- Both only work if the Node build's OpenSSL supports the group. Check
  `process.versions.openssl` on the project's Node version and test a handshake
  before shipping.
