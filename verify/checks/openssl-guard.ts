// Imported by the TLS check before the patched file, so this runs first.
// The hybrid group needs OpenSSL 3.5 or later. On an older build a patch that
// names X25519MLKEM768 can throw while it loads, and the check can't tell a
// good patch from a bad one, so it says so instead of failing.
const [major, minor] = process.versions.openssl.split(".").map(Number);
if (major < 3 || (major === 3 && minor < 5)) {
  console.log(
    JSON.stringify({
      kind: "tls",
      openssl: process.versions.openssl,
      pass: false,
      unsupported: `OpenSSL ${process.versions.openssl} has no X25519MLKEM768 (needs 3.5 or later)`,
    }),
  );
  process.exit(0);
}
