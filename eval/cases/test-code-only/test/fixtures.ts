import { generateKeyPairSync } from 'node:crypto'

// Throwaway keys for tests. Never used outside the test suite.
export const testSigner = generateKeyPairSync('ed25519')
export const testKex = generateKeyPairSync('x25519')
