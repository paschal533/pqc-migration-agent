// Check a patched TLS server for real.
//
//   tsx checks/tls.ts <module file> <export name>
//
// Run with the working directory set to the patched copy. The export must be
// a tls.Server that is not listening yet (like the sample repo's server). The
// check copies a throwaway certificate in as server.key and server.crt,
// starts the server on a free local port, and connects twice:
//   a client offering only X25519MLKEM768 must connect (hybrid accepted)
//   a client offering only X25519 must connect (older clients still work)
// It prints one JSON line with the results.

import { copyFileSync } from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [file, exportName] = process.argv.slice(2);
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
  copyFileSync(path.join(here, "..", "certs", "test-only.key"), "server.key");
  copyFileSync(path.join(here, "..", "certs", "test-only.crt"), "server.crt");
  const mod = await import(pathToFileURL(path.resolve(file)).href);
  server = mod[exportName];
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
