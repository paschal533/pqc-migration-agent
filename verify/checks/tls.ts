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

// The hybrid group needs OpenSSL 3.5 or later. On an older build the check
// can't tell a good patch from a bad one, so it says so instead of failing.
const [major, minor] = process.versions.openssl.split(".").map(Number);
if (major < 3 || (major === 3 && minor < 5)) {
  console.log(JSON.stringify({ ...result, pass: false, unsupported: `OpenSSL ${process.versions.openssl} has no X25519MLKEM768 (needs 3.5 or later)` }));
  process.exit(0);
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
