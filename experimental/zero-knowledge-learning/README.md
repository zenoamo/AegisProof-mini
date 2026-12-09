# Zero-Knowledge Learning (experimental)

Minimal prototype of [zero-knowledge learning](https://github.com/zenoamo/project-episteme/blob/main/docs/zero-knowledge-learning.md):
learning itself is zero-knowledge, not learning with a proof attached.

The learner starts from exactly zero weights — fixed by the circuit,
so no prior knowledge can be smuggled in (import-free). One
Hebbian/perceptron-style update is applied to private data:

```text
w_after[j] = sum_i y_i * x_i[j]        (w_before = 0)
```

Public signals are only two Poseidon commitments, to the data and to
the learned model. The Groth16 proof shows, without revealing the
data or the weights, that:

1. the committed model is exactly the result of the update rule
   applied to the committed data, starting from zero, and
2. the resulting classifier separates every private training sample
   with a positive margin (`y_i * (w . x_i) >= 1`, enforced by bit
   decomposition).

## Run

```bash
node experimental/zero-knowledge-learning/learn.mjs
```

This compiles the circuit, runs a development ceremony
(single contributor — **not** a production trusted setup), learns,
proves, verifies, and checks that a tampered public commitment fails
verification. Build artifacts land in `build/` and are not committed.

## Limits

- Toy scale: 4 samples, 2 features, one update step, integer arithmetic.
- The proof guarantees the update rule and separation on the committed
  data. It does not guarantee the data is true, that the model
  generalizes, or that outputs cannot leak information over time.
- Data and weights are private to the prover in this prototype;
  the leakage-free axis in full (secret-shared / encrypted training
  where no single party holds them) is future work.
