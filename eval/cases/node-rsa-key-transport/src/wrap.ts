import { publicEncrypt, privateDecrypt, randomBytes, constants, KeyObject } from 'node:crypto'

// Send a fresh AES key to the server by wrapping it with the server's RSA key.
export function wrapSessionKey(serverPublicKey: KeyObject) {
  const sessionKey = randomBytes(32)
  const wrapped = publicEncrypt({ key: serverPublicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, sessionKey)
  return { sessionKey, wrapped }
}

export function unwrapSessionKey(serverPrivateKey: KeyObject, wrapped: Buffer) {
  return privateDecrypt({ key: serverPrivateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, wrapped)
}
