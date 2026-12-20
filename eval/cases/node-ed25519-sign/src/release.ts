import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')

export function signRelease(path: string): Buffer {
  return crypto.sign(null, readFileSync(path), privateKey)
}

export function verifyRelease(path: string, signature: Buffer): boolean {
  return crypto.verify(null, readFileSync(path), publicKey, signature)
}
