import { x25519 } from '@noble/curves/ed25519.js'

export function pairDevices(mySecret: Uint8Array, theirPublic: Uint8Array) {
  const shared = x25519.getSharedSecret(mySecret, theirPublic)
  return shared
}
