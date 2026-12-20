import { generateKeyPairSync, diffieHellman, KeyObject } from 'node:crypto'

export function newKeys() {
  return generateKeyPairSync('x25519')
}

export function sharedSecret(privateKey: KeyObject, publicKey: KeyObject): Buffer {
  return diffieHellman({ privateKey, publicKey })
}
