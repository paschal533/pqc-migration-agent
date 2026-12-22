import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'

// Local development only. Writes a throwaway key for the dev server.
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
writeFileSync('dev-key.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }))
