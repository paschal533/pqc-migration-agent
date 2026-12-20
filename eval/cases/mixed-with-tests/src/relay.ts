import { createLibp2p } from 'libp2p'
import { webSockets } from '@libp2p/websockets'
import { noise } from '@chainsafe/libp2p-noise'
import { circuitRelayServer } from '@libp2p/circuit-relay-v2'

export function startRelay(privateKey: any) {
  return createLibp2p({
    privateKey,
    transports: [webSockets()],
    connectionEncrypters: [noise()],
    services: { relay: circuitRelayServer() },
  })
}
