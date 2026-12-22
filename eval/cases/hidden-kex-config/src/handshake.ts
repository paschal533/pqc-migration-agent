import { generateKeyPairSync, diffieHellman as agree, KeyObject } from 'node:crypto'
import { config } from './config.js'

export function newHandshake() {
  const keys = generateKeyPairSync(config.handshakeCurve as 'x25519')
  return {
    publicKey: keys.publicKey,
    finish: (peer: KeyObject) => agree({ privateKey: keys.privateKey, publicKey: peer }),
  }
}
