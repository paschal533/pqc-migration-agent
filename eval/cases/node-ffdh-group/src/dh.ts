import { getDiffieHellman, createHash } from 'node:crypto'

export function legacyKeyAgreement(peerPublic: Buffer) {
  const dh = getDiffieHellman('modp14')
  dh.generateKeys()
  const secret = dh.computeSecret(peerPublic)
  return { ourPublic: dh.getPublicKey(), key: createHash('sha256').update(secret).digest() }
}
