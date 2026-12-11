pragma circom 2.2.2;

include "poseidon.circom";
include "bitify.circom";

// Zero-Knowledge Learning, MPC-proving mini circuit.
//
// Reduced-scale counterpart of circuit-v3.circom for the
// secret-shared-witness (collaborative Groth16) experiment in
// learn-mpc.mjs.  Same public-information policy as v3: the exact
// correct count stays private and the proof only shows it meets a
// public threshold.  Public signals are two Poseidon commitments
// (data, model) plus the threshold -- nothing else.
//
//   8 private samples, 4 features, zero initial weights fixed by
//   the circuit (import-free), one Hebbian update
//     w[j] = sum_i y_i * x_i[j]
//   margin_i = y_i * (w . x_i), correct iff margin_i >= 1.
//
// Private: data, weights, margins, bits, salt.

template ZeroKnowledgeLearningMpcMini() {
    var N = 8;
    var D = 4;

    signal input x[N][D];
    signal input y[N];
    signal input w[D];
    signal input absMargin[N];
    signal input correctBit[N];
    signal input salt;
    signal input dataCommitment;
    signal input modelCommitment;
    signal input threshold;

    for (var i = 0; i < N; i++) { y[i] * y[i] === 1; }

    // One Hebbian update from zero weights.
    signal updProd[N][D];
    for (var j = 0; j < D; j++) {
        var s = 0;
        for (var i = 0; i < N; i++) {
            updProd[i][j] <== y[i] * x[i][j];
            s += updProd[i][j];
        }
        w[j] === s;
    }

    // Margins and threshold-only accuracy.
    signal scoreProd[N][D];
    signal score[N];
    signal margin[N];
    signal ca[N];
    component marginBits[N];
    var correctSum = 0;
    for (var i = 0; i < N; i++) {
        var s = 0;
        for (var j = 0; j < D; j++) {
            scoreProd[i][j] <== w[j] * x[i][j];
            s += scoreProd[i][j];
        }
        score[i] <== s;
        margin[i] <== y[i] * score[i];
        correctBit[i] * (correctBit[i] - 1) === 0;
        ca[i] <== correctBit[i] * absMargin[i];
        margin[i] === 2 * ca[i] - absMargin[i];
        marginBits[i] = Num2Bits(12);
        marginBits[i].in <== absMargin[i] - 1;
        correctSum += correctBit[i];
    }
    component thresholdBits = Num2Bits(4);
    thresholdBits.in <== correctSum - threshold;

    // Commitments: packed samples + salt, weights + salt.
    signal packed[N];
    for (var i = 0; i < N; i++) {
        var p = 0;
        var mult = 1;
        for (var j = 0; j < D; j++) {
            p += (x[i][j] + 4) * mult;
            mult *= 8;
        }
        packed[i] <== 2 * p + (y[i] + 1) * mult;
    }
    component dataHash = Poseidon(N + 1);
    for (var i = 0; i < N; i++) { dataHash.inputs[i] <== packed[i]; }
    dataHash.inputs[N] <== salt;
    dataCommitment === dataHash.out;

    component modelHash = Poseidon(D + 1);
    for (var j = 0; j < D; j++) { modelHash.inputs[j] <== w[j]; }
    modelHash.inputs[D] <== salt;
    modelCommitment === modelHash.out;
}

component main {public [dataCommitment, modelCommitment, threshold]} =
    ZeroKnowledgeLearningMpcMini();
