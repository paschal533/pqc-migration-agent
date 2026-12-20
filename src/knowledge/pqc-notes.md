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

- js-libp2p's usual encrypter is `noise()` from `@chainsafe/libp2p-noise`, which
  runs `Noise_XX_25519_ChaChaPoly_SHA256`. The X25519 exchange is exposed to
  harvest-now-decrypt-later.
- The hybrid option is a Noise handshake with the HFS extension (the `XXhfs`
  pattern, which adds the `e1` and `ekem1` tokens) using X25519 plus
  ML-KEM-768. A NoiseHFS implementation is merged in nim-libp2p, with work in
  progress for js-libp2p (proposal: https://github.com/libp2p/js-libp2p/issues/3683),
  py-libp2p and the libp2p specs (https://github.com/libp2p/specs/pull/727).
- Check before claiming a package name or protocol id for js. As far as these
  notes know there is no released js package yet, so a proposal should say that
  the hybrid encrypter comes from the in-progress work and name it as pending.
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
- Replacement: hybrid X25519 plus ML-KEM-768. In JS, `@noble/post-quantum`
  provides `ml_kem768` with `keygen()`, `encapsulate(publicKey)` which returns
  `{ cipherText, sharedSecret }`, and `decapsulate(cipherText, secretKey)`.
- Newer Node releases built on OpenSSL 3.5 or later add ML-KEM to `node:crypto`.
  Check the project's Node version and its crypto docs before relying on it.
- Noble packages changed import paths between major versions (v2 uses `.js`
  subpaths like `@noble/post-quantum/ml-kem.js`). Check the installed version.
- Sketch of a hybrid shared key:

```ts
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

// The peer publishes both an X25519 public key and an ML-KEM-768 public key.
const { cipherText, sharedSecret: pqSecret } = ml_kem768.encapsulate(peerKemPublicKey);
const ecSecret = x25519.getSharedSecret(mySecretKey, peerX25519PublicKey);
const sessionKey = hkdf(sha256, concat(ecSecret, pqSecret), salt, info, 32);
// Send cipherText to the peer so it can decapsulate the same pqSecret.
```

- The protocol changes too: the peer now has to send `cipherText`, and both
  sides need the bigger public key. Call that out in the migration note.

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

- JOSE (JWT) has no widely deployed post-quantum algorithm yet. IETF drafts
  define ML-DSA for JOSE and COSE.
- Proposal shape: keep the current algorithm, move the algorithm choice to one
  config value so it can change, and keep tokens short-lived. Forging needs a
  quantum computer at the time of use, so this is low priority.

## tls

- TLS 1.3 has a standard hybrid group, `X25519MLKEM768`, supported by OpenSSL 3.5
  and later and by major browsers.
- In Node, `ecdhCurve` sets the groups a TLS server or client offers. Putting
  `X25519MLKEM768` first, followed by the classical groups, gives hybrid key
  exchange where both sides support it and falls back otherwise.
- This only works if the Node build's OpenSSL supports the group. Check with the
  project's Node version and test a handshake before shipping.
