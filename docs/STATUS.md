# Status and generation map

This page is the shortest answer to "which part is current?".

| Area | Location | Status |
| --- | --- | --- |
| Root protocol | `circuit/`, `src/`, `keys/` | Current reference line. One public signal: `commitment`. |
| Mini 0.2.0 | `experimental/mini-0.2.0/` | Experimental. Five public signals. Not accepted by the root verifier. |
| FrozenCore experiments | `frozencore/` | Experimental. Separate circuits and keys. |
| Local TEE simulation | `experimental/local-tee/` | Simulation only. No hardware isolation or remote attestation. |
| Sepolia integration | `experimental/sepolia/` | Testnet integration for the root one-signal verifier. |

## Rules of thumb

- Root artifacts and experimental artifacts are not interchangeable.
- A proof is only meaningful with the verification key and public-signal
  schema of its own generation.
- SHA-256 manifest checks prove file consistency, not origin.
- Development-mode `verify` does not require an ML-DSA signature.
- Production mode requires an external ML-DSA-87 signature over manifest and baseline bytes. See [TRUST_ANCHOR.md](TRUST_ANCHOR.md).
- Mini 0.1.0 proves a Poseidon preimage of `commitment`. It does not authenticate a subject or prevent replay.
- The development ceremony is single-contributor; do not treat it as a
  production trusted setup.

## Where to start

1. Read the root `README.md` Quick Start.
2. Run `npm ci`, `npm test`, and `npm run integrity`.
3. Read `docs/THREAT_MODEL.md` before relying on any security claim.
