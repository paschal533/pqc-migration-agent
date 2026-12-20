import crypto from 'node:crypto'

export function startHandshake() {
  const ecdh = crypto.createECDH('prime256v1')
  const publicKey = ecdh.generateKeys()
  return {
    publicKey,
    finish(peerPublicKey: Buffer) {
      const secret = ecdh.computeSecret(peerPublicKey)
      return crypto.createHash('sha256').update(secret).digest()
    },
  }
}
