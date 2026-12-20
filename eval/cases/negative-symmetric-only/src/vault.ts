import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'

export function encrypt(key: Buffer, plaintext: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return { iv, body, tag: cipher.getAuthTag() }
}

export function decrypt(key: Buffer, box: { iv: Buffer; body: Buffer; tag: Buffer }) {
  const decipher = createDecipheriv('aes-256-gcm', key, box.iv)
  decipher.setAuthTag(box.tag)
  return Buffer.concat([decipher.update(box.body), decipher.final()])
}

export const fingerprint = (data: Buffer) => createHash('sha256').update(data).digest('hex')
