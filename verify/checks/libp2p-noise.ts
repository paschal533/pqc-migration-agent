// Check a patched libp2p node for real.
//
//   node <bundled check> <export name>
//
// The export must be a function that creates a libp2p node (like the sample
// repo's startNode). The check builds two patched nodes and one node that
// only speaks classical Noise, then dials:
//   patched -> patched must negotiate the hybrid protocol
//   classical -> patched must still connect, on classical /noise
// It prints one JSON line with what was negotiated.

// "@patched" is the patched file. src/verify.ts bundles this check together
// with it, so the check runs as one plain JS file with no loader.
import * as patched from "@patched";
import { createLibp2p, type Libp2p } from "libp2p";
import { tcp } from "@libp2p/tcp";
import { yamux } from "@libp2p/yamux";
import { noise } from "@libp2p/noise";
import { NOISE_HFS_PROTOCOL_ID } from "noise-hfs-pr3762";

const [exportName] = process.argv.slice(2);
const result: Record<string, unknown> = { kind: "libp2p-noise", expectedHybrid: NOISE_HFS_PROTOCOL_ID };
const nodes: Libp2p[] = [];

function localAddr(node: Libp2p) {
  const addr = node.getMultiaddrs().find((a) => a.toString().includes("/ip4/127.0.0.1/"));
  if (!addr) throw new Error("patched node is not listening on a local TCP address");
  return addr;
}

try {
  const factory = (patched as Record<string, unknown>)[exportName];
  if (typeof factory !== "function") throw new Error(`${exportName} is not exported as a function`);

  const a: Libp2p = await factory();
  const b: Libp2p = await factory();
  nodes.push(a, b);
  const classical = await createLibp2p({
    addresses: { listen: ["/ip4/127.0.0.1/tcp/0"] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
  });
  nodes.push(classical);

  const hybrid = await a.dial(localAddr(b));
  result.patchedToPatched = hybrid.encryption;
  try {
    const old = await classical.dial(localAddr(a));
    result.classicalToPatched = old.encryption;
  } catch (err) {
    result.classicalToPatched = `failed: ${err instanceof Error ? err.message : String(err)}`;
  }
} catch (err) {
  result.error = err instanceof Error ? err.message : String(err);
} finally {
  await Promise.allSettled(nodes.map((n) => n.stop()));
}

result.pass = result.patchedToPatched === NOISE_HFS_PROTOCOL_ID && result.classicalToPatched === "/noise";
console.log(JSON.stringify(result));
process.exit(0);
