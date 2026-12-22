import { CompactEncrypt, importJWK } from 'jose'

export async function encryptForRecipient(recipientJwk: Record<string, string>, payload: string) {
  const key = await importJWK(recipientJwk, 'ECDH-ES+A256KW')
  return new CompactEncrypt(new TextEncoder().encode(payload))
    .setProtectedHeader({ alg: 'ECDH-ES+A256KW', enc: 'A256GCM' })
    .encrypt(key)
}
