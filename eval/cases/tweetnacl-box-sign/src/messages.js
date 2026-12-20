import nacl from 'tweetnacl'

export function seal(message, nonce, theirPublicKey, mySecretKey) {
  return nacl.box(message, nonce, theirPublicKey, mySecretKey)
}

export function signNote(note, signingSecretKey) {
  return nacl.sign.detached(note, signingSecretKey)
}
