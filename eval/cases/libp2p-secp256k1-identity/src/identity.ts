import { generateKeyPair, privateKeyToProtobuf } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { writeFile } from 'node:fs/promises'

// Ethereum-style identity so the node ID matches the wallet curve
export async function createIdentity(path: string) {
  const key = await generateKeyPair('secp256k1')
  await writeFile(path, privateKeyToProtobuf(key))
  return peerIdFromPrivateKey(key)
}
