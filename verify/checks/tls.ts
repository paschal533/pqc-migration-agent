// Check a patched TLS server for real.
//
//   node <bundled check> <export name>
//
// Run with the working directory set to the patched copy. The export must be
// a tls.Server that is not listening yet (like the sample repo's server). The
// check starts it on a free local port and connects twice:
//   a client offering only X25519MLKEM768 must connect (hybrid accepted)
//   a client offering only X25519 must connect (older clients still work)
// It prints one JSON line with the results.

// "@patched" is the patched file. src/verify.ts bundles this check together
// with it, and copies the test certificate in as server.key and server.crt
// before it starts, so the check runs as one plain JS file with no loader.
// The OpenSSL check comes first, so it runs before the patched file loads.
import "./openssl-guard.js";
import tls from "node:tls";
import * as patched from "@patched";

const [exportName] = process.argv.slice(2);
const result: Record<string, unknown> = { kind: "tls", openssl: process.versions.openssl };

function connect(port: number, group: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: "127.0.0.1", port, rejectUnauthorized: false, ecdhCurve: group, minVersion: "TLSv1.3" },
      () => {
        socket.end();
        resolve("connected");
      },
    );
    socket.on("error", (err: NodeJS.ErrnoException) => resolve(`failed: ${err.code ?? err.message}`));
  });
}

let server: unknown;
try {
  server = (patched as Record<string, unknown>)[exportName];
  if (!(server instanceof tls.Server)) throw new Error(`${exportName} is not exported as a tls.Server`);
  const s = server;
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", () => resolve()));
  const port = (s.address() as { port: number }).port;
  result.hybridOnlyClient = await connect(port, "X25519MLKEM768");
  result.classicalOnlyClient = await connect(port, "X25519");
} catch (err) {
  result.error = err instanceof Error ? err.message : String(err);
} finally {
  if (server instanceof tls.Server) server.close();
}

result.pass = result.hybridOnlyClient === "connected" && result.classicalOnlyClient === "connected";
console.log(JSON.stringify(result));
process.exit(0);
