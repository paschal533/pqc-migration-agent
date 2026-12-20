import { describe, it, expect } from 'vitest'
import { generateKeyPair } from '@libp2p/crypto/keys'
import { startRelay } from '../src/relay.js'

describe('relay', () => {
  it('starts', async () => {
    const node = await startRelay(await generateKeyPair('Ed25519'))
    expect(node.peerId).toBeDefined()
    await node.stop()
  })
})
