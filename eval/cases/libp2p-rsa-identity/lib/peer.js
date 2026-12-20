const { createRSAPeerId } = require('@libp2p/peer-id-factory')

async function loadOrCreatePeer(store) {
  const existing = await store.get('peer')
  if (existing) return existing
  const peerId = await createRSAPeerId({ bits: 2048 })
  await store.put('peer', peerId)
  return peerId
}

module.exports = { loadOrCreatePeer }
