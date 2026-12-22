const crypto = require('crypto')

// Key exchange methods, most preferred first. The hybrid method is offered
// whenever the runtime can do it; the rest stay for older servers.
const KEX = [
  ...(supportsMlkemHybrid() ? ['mlkem768x25519-sha256'] : []),
  'curve25519-sha256',
  'ecdh-sha2-nistp256',
  'diffie-hellman-group14-sha256',
]

function supportsMlkemHybrid() {
  return typeof crypto.encapsulate === 'function'
}

module.exports = { KEX }
