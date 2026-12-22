import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

// Hybrid X25519 + ML-KEM-768. Safe as long as either one holds.
export function hybridInitiate(peerX25519Pub: Uint8Array, peerKemPub: Uint8Array, mySecret: Uint8Array) {
  const { cipherText, sharedSecret: pq } = ml_kem768.encapsulate(peerKemPub)
  const ec = x25519.getSharedSecret(mySecret, peerX25519Pub)
  const key = hkdf(sha256, new Uint8Array([...ec, ...pq]), undefined, new TextEncoder().encode('hybrid-v1'), 32)
  return { cipherText, key }
}
