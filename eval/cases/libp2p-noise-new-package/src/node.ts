import { createLibp2p } from 'libp2p'
import { webSockets } from '@libp2p/websockets'
import { noise } from '@libp2p/noise'
import { yamux } from '@libp2p/yamux'

export function startBrowserNode(staticNoiseKey?: Uint8Array) {
  return createLibp2p({
    transports: [webSockets()],
    connectionEncrypters: [noise({ staticNoiseKey })],
    streamMuxers: [yamux()],
  })
}
