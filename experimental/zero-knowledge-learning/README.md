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

## v2: serious scale

`circuit-v2.circom` / `learn-v2.mjs` scale the prototype up:

- 64 private training samples, 128 private held-out test samples,
  8 features
- 16 epochs of fixed-point batch gradient descent on squared loss,
  from zero weights fixed by the circuit
- public signals: train/test/model Poseidon commitments and the
  exact train/test correct counts — accuracy is proven, not claimed
- inflating the public test accuracy by one fails verification

```bash
node experimental/zero-knowledge-learning/learn-v2.mjs
```

Reference run: 59,417 constraints, train 64/64, test 119/128.
The development ceremony dominates the first run (~37 minutes in
Codespaces) while proving takes seconds, so ceremony artifacts are
cached in `build-v2/` keyed by the r1cs hash and reused on later
runs. Set `ZKL_FORCE_CEREMONY=1` to redo the ceremony from scratch.
Build artifacts are not committed.

## v3: threshold-only, no public seed

`circuit-v3.circom` / `learn-v3.mjs` remove the remaining public
leakage from v2: exact train/test correct counts are private, and
the proof only shows they meet public thresholds (train >= 58/64,
test >= 109/128). Data is generated from a crypto-random seed that
is never printed or stored, salts are crypto-random, and exact
accuracy and final weights are not printed. Public signals are the
three commitments plus the two thresholds. The prover still holds
the data and weights; secret-shared/MPC proving is the next step.

## MPC mini: secret-shared witness

`circuit-mpc.circom` / `learn-mpc.mjs` attack the remaining v3
leakage axis -- the prover holding all plaintext.  A reduced
circuit (8 samples, 4 features, one Hebbian update, threshold-only
public accuracy as in v3) is proven collaboratively by 3 simulated
parties holding additive shares of the witness: witness extension
(learning update, margins, both Poseidon commitments; 2,173 of
2,334 wires) and Groth16 proving (per-share MSMs/FFTs, Beaver
multiplication for the QAP pointwise products and the r*s term)
run without reconstructing the witness.  Tampering with one
party's share or with a public commitment fails verification.

Simulation boundaries: parties share one process, a dealer role
shares the inputs, the auxiliary witness (absMargin/correctBit/bit
decompositions, 116 wires) and Beaver triples, and there is no
collusion or malicious-party resistance.  This demonstrates the
collaborative-proving core, not production MPC security.

```bash
node experimental/zero-knowledge-learning/learn-mpc.mjs
```
