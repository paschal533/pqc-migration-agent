const { createDiffieHellman, createECDH } = require('crypto')

// Implementations of the classical methods listed after the hybrid one in
// constants.js. They only run when the peer can't do the hybrid method.
function startGroup14(prime, generator) {
  const dh = createDiffieHellman(prime, generator)
  return { publicKey: dh.generateKeys(), finish: (peer) => dh.computeSecret(peer) }
}

function startNistp256() {
  const ecdh = createECDH('prime256v1')
  return { publicKey: ecdh.generateKeys(), finish: (peer) => ecdh.computeSecret(peer) }
}

module.exports = { startGroup14, startNistp256 }
