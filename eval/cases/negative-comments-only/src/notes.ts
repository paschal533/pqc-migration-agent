/*
 * History: we used to call crypto.createECDH('prime256v1') here and
 * generateKeyPair('Ed25519') for identities. Both were removed in v3.
 */
// TODO: never go back to noise() without the hybrid handshake
export const PROTOCOL_VERSION = 3
