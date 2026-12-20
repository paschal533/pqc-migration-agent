import tls from 'node:tls'
import { readFileSync } from 'node:fs'

export const server = tls.createServer({
  key: readFileSync('server.key'),
  cert: readFileSync('server.crt'),
  minVersion: 'TLSv1.3',
  ecdhCurve: 'X25519:P-256',
}, (socket) => {
  socket.end('hello\n')
})
