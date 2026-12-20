import jwt from 'jsonwebtoken'
import { readFileSync } from 'node:fs'

const privateKey = readFileSync('keys/jwt.pem')

export function issueToken(userId: string) {
  return jwt.sign({ sub: userId }, privateKey, { algorithm: 'RS256', expiresIn: '15m' })
}

export function checkToken(token: string, publicKey: Buffer) {
  return jwt.verify(token, publicKey, { algorithms: ['RS256'] })
}
