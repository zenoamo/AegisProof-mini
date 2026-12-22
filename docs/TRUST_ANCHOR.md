# Trust anchor and operating modes

AegisProof-mini has two operating modes.

## Development mode

This is the default. `verify` checks the envelope, the local SHA-256 integrity of the working tree, and Groth16. It does not require an ML-DSA signature. Development mode is for the experimental reference line.

## Production mode

Set `AEGISPROOF_MODE=production`, or call `verify(envelope, root, { mode: "production", trust })`, or run:

```bash
node src/cli/index.js verify --proof proof.json --production --public-key trusted-public.json --signature manifest.sig
```

Production mode is fail-closed. Verification succeeds only when all of the following hold:

1. The caller supplies an ML-DSA-87 public key and signature. The repository does not ship a trusted public key.
2. The signature uses the existing key and signature JSON fields: `algorithm`, `context`, `publicKey`, `digest`, `signature`.
3. The signed digest is `trustAnchorDigest(manifestBytes, baselineBytes)`: SHA-256 over the domain string `aegisproof-mini/trust-anchor/v1`, then length-prefixed `artifacts/manifest.json` bytes and `artifacts/baseline.json` bytes.
4. Groth16 verification succeeds under the verification key whose bytes passed integrity.

A rewritten tree that keeps SHA-256 self-consistent still fails production verification unless the holder of the trusted secret key signs the new manifest and baseline.

## What this repository still does not provide

- A production multi-party ceremony
- A published, independently hosted trust root
- Subject authentication from the 0.1.0 commitment statement

The development ceremony remains `production: false`. Production mode authenticates the committed files against an external key. It does not turn the development zkey into a production trusted setup.

`experimental/mini-0.2.0` remains an experimental generation. Its verifier still checks Groth16 and local SHA-256 integrity. It does not implement the root production-mode gate.

## Key rotation

1. Generate a new ML-DSA-87 key pair outside the repository.
2. Sign the current manifest and baseline with `sign`.
3. Distribute the new public key through a channel that is not this Git tree.
4. Point production verifiers at the new public key.
5. Retire the previous public key after verifiers have moved.

Keep secret keys outside the repository, in a file whose name ends with `.mldsa.sk`.
