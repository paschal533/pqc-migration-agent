// The rule table for the scanner.
//
// Each rule is a regular expression that matches one way JS/TS code uses
// classical public-key crypto. Rules are deliberately simple: the scanner's
// job is to find candidates quickly and cheaply. Claude's job is to read the
// surrounding code and decide what each candidate really is.

export type Category = "key-exchange" | "signature" | "pq-already";

export type Priority = "high" | "medium" | "low" | "info";

export interface Rule {
  id: string;
  /** The classical primitive this rule points at, in plain words. */
  primitive: string;
  category: Category;
  /**
   * Key exchange is "high" because of harvest-now-decrypt-later: traffic
   * recorded today can be decrypted once a large quantum computer exists.
   * Signatures are "medium": they can only be forged once that computer
   * exists, but long-lived identities still need a plan.
   */
  priority: Priority;
  pattern: RegExp;
  /** A line that also matches this is skipped (for example a hybrid group already set). */
  exclude?: RegExp;
  /** Topic in the PQC notes that explains the migration for this rule. */
  topic: string;
}

export const RULES: Rule[] = [
  // libp2p
  {
    id: "libp2p-noise",
    primitive: "Noise XX handshake with X25519",
    category: "key-exchange",
    priority: "high",
    // The package moved from @chainsafe/libp2p-noise to @libp2p/noise.
    // noise() and noise({ ...options }) are both the libp2p encrypter.
    pattern: /@chainsafe\/libp2p-noise|@libp2p\/noise\b|\bnoise\s*\(\s*(?:\)|\{)/,
    topic: "libp2p-noise",
  },
  {
    id: "libp2p-ed25519-identity",
    primitive: "Ed25519 peer identity",
    category: "signature",
    priority: "medium",
    pattern: /generateKeyPair\s*\(\s*['"]Ed25519['"]|createEd25519PeerId/,
    topic: "libp2p-identity",
  },
  {
    id: "libp2p-secp256k1-identity",
    primitive: "secp256k1 peer identity",
    category: "signature",
    priority: "medium",
    pattern: /generateKeyPair\s*\(\s*['"]secp256k1['"]|createSecp256k1PeerId/,
    topic: "libp2p-identity",
  },
  {
    id: "libp2p-rsa-identity",
    primitive: "RSA peer identity",
    category: "signature",
    priority: "medium",
    pattern: /generateKeyPair\s*\(\s*['"]RSA['"]|createRSAPeerId/,
    topic: "libp2p-identity",
  },

  // node:crypto
  {
    id: "node-ecdh",
    primitive: "ECDH / X25519 key agreement (node:crypto)",
    category: "key-exchange",
    priority: "high",
    pattern:
      /\bcreateECDH\s*\(|\bdiffieHellman\s*\(|generateKeyPair(?:Sync)?\s*\(\s*['"](?:x25519|x448|ec)['"]/,
    topic: "node-key-exchange",
  },
  {
    id: "node-signature",
    primitive: "Ed25519 / ECDSA / RSA signatures (node:crypto)",
    category: "signature",
    priority: "medium",
    pattern:
      /generateKeyPair(?:Sync)?\s*\(\s*['"](?:ed25519|ed448|rsa|rsa-pss|dsa)['"]|\bcreateSign\s*\(|\bcrypto\.sign\s*\(/,
    topic: "node-signatures",
  },

  {
    id: "node-ffdh",
    primitive: "Finite-field Diffie-Hellman (node:crypto)",
    category: "key-exchange",
    priority: "high",
    pattern: /\b(?:createDiffieHellman|getDiffieHellman|createDiffieHellmanGroup)\s*\(/,
    topic: "node-key-exchange",
  },
  {
    id: "node-rsa-encryption",
    primitive: "RSA encryption or key transport (node:crypto)",
    // Wrapping a session key with RSA is key exchange in all but name, and
    // just as exposed to harvest-now-decrypt-later.
    category: "key-exchange",
    priority: "high",
    pattern: /\b(?:publicEncrypt|privateDecrypt)\s*\(/,
    topic: "key-transport",
  },

  // WebCrypto
  {
    id: "webcrypto-ecdh",
    primitive: "ECDH / X25519 key agreement (WebCrypto)",
    category: "key-exchange",
    priority: "high",
    pattern: /name\s*:\s*['"](?:ECDH|X25519)['"]/,
    topic: "node-key-exchange",
  },
  {
    id: "webcrypto-rsa-oaep",
    primitive: "RSA-OAEP encryption or key transport (WebCrypto)",
    category: "key-exchange",
    priority: "high",
    pattern: /name\s*:\s*['"]RSA-OAEP['"]/,
    topic: "key-transport",
  },
  {
    id: "webcrypto-signature",
    primitive: "ECDSA / Ed25519 / RSA signatures (WebCrypto)",
    category: "signature",
    priority: "medium",
    pattern: /name\s*:\s*['"](?:ECDSA|Ed25519|RSASSA-PKCS1-v1_5|RSA-PSS)['"]/,
    topic: "node-signatures",
  },

  // Popular libraries
  {
    id: "noble-x25519",
    primitive: "X25519 key agreement (@noble/curves)",
    category: "key-exchange",
    priority: "high",
    pattern: /\bx25519\.(?:getSharedSecret|utils|keygen)|\bx25519\s*}\s*from\s*['"]@noble\/curves/,
    topic: "node-key-exchange",
  },
  {
    id: "noble-signature",
    primitive: "Ed25519 / secp256k1 signatures (@noble/curves)",
    category: "signature",
    priority: "medium",
    pattern: /\b(?:ed25519|secp256k1)\.sign\s*\(/,
    topic: "node-signatures",
  },
  {
    id: "tweetnacl-box",
    primitive: "Curve25519 box (tweetnacl)",
    category: "key-exchange",
    priority: "high",
    pattern: /\bnacl\.box\b/,
    topic: "node-key-exchange",
  },
  {
    id: "tweetnacl-sign",
    primitive: "Ed25519 signatures (tweetnacl)",
    category: "signature",
    priority: "medium",
    pattern: /\bnacl\.sign\b/,
    topic: "node-signatures",
  },
  {
    id: "jwt-classical-alg",
    primitive: "JWT signed with RSA / ECDSA / EdDSA",
    category: "signature",
    priority: "low",
    pattern: /\b(?:algorithms?|alg)\s*:\s*\[?\s*['"](?:(?:RS|ES|PS)(?:256|384|512)|EdDSA)['"]/,
    topic: "jwt",
  },
  {
    id: "jose-ecdh-es",
    primitive: "JOSE ECDH-ES key agreement",
    category: "key-exchange",
    priority: "high",
    pattern: /['"]ECDH-ES(?:\+A(?:128|192|256)KW)?['"]/,
    topic: "jwt",
  },
  {
    id: "tls-ecdh-curve",
    primitive: "TLS key exchange groups set without a hybrid PQ group",
    category: "key-exchange",
    priority: "high",
    pattern: /\becdhCurve\s*:/,
    exclude: /MLKEM/i,
    topic: "tls",
  },

  // Already post-quantum: reported so the agent does not re-propose a change.
  {
    id: "pq-present",
    primitive: "Post-quantum primitive already in use",
    category: "pq-already",
    priority: "info",
    pattern: /ml_kem\d+|ml_dsa\d+|ml-kem-\d+|ml-dsa-\d+|@noble\/post-quantum|MLKEM|XXhfs|noise-?hfs|noiseHFS|sntrup761/i,
    topic: "hybrid",
  },
];
