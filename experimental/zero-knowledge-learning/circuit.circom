pragma circom 2.2.2;

include "poseidon.circom";
include "bitify.circom";
include "comparators.circom";

template FeatureRange() {
    signal input in;
    signal shifted;
    shifted <== in + 4;
    component bits = Num2Bits(4);
    bits.in <== shifted;
    component upper = LessEqThan(4);
    upper.in[0] <== shifted;
    upper.in[1] <== 8;
    upper.out === 1;
}

template Signed16() {
    signal input in;
    component bits = Num2Bits(16);
    bits.in <== in + 32768;
}

// Zero-Knowledge Learning, minimal prototype.
//
// The learner starts from exactly zero weights (import-free: no prior
// knowledge can be smuggled in, because the initial model is fixed by
// the circuit, not chosen by the prover).  One Hebbian/perceptron-style
// update is applied to private data:
//
//     w_after[j] = sum_i y_i * x_i[j]        (w_before = 0)
//
// Public:  dataCommitment, modelCommitment
// Private: x[4][2], y[4], wAfter[2], salts
//
// The proof shows, without revealing data or weights, that
//   1. the committed model is exactly the result of the update rule
//      applied to the committed data, starting from zero, and
//   2. the resulting classifier separates every private training
//      sample with a positive margin: y_i * (w . x_i) >= 1.
//
// Margin positivity is enforced by bit decomposition: a field element
// equal to a 16-bit number is a small non-negative integer, so a
// negative margin (a huge field element) cannot satisfy it.

template ZeroKnowledgeLearning() {
    signal input x[4][2];
    signal input y[4];
    signal input wAfter[2];
    signal input dataSalt;
    signal input modelSalt;
    signal input dataCommitment;
    signal input modelCommitment;

    // Labels are exactly +1 or -1. Features stay in [-4, 4].
    component featureRange[4][2];
    component weightRange[2];
    for (var i = 0; i < 4; i++) {
        y[i] * y[i] === 1;
        for (var j = 0; j < 2; j++) {
            featureRange[i][j] = FeatureRange();
            featureRange[i][j].in <== x[i][j];
        }
    }
    for (var j = 0; j < 2; j++) {
        weightRange[j] = Signed16();
        weightRange[j].in <== wAfter[j];
    }

    // Learning rule from zero initial weights.
    signal prod[4][2];
    for (var i = 0; i < 4; i++) {
        for (var j = 0; j < 2; j++) {
            prod[i][j] <== y[i] * x[i][j];
        }
    }
    for (var j = 0; j < 2; j++) {
        wAfter[j] === prod[0][j] + prod[1][j] + prod[2][j] + prod[3][j];
    }

    // Positive margin on every private sample.
    component marginBits[4];
    signal wx[4][2];
    signal score[4];
    signal margin[4];
    for (var i = 0; i < 4; i++) {
        wx[i][0] <== wAfter[0] * x[i][0];
        wx[i][1] <== wAfter[1] * x[i][1];
        score[i] <== wx[i][0] + wx[i][1];
        margin[i] <== y[i] * score[i];
        marginBits[i] = Num2Bits(16);
        marginBits[i].in <== margin[i] - 1;
    }

    // Commitments bind the proof to one data set and one model.
    component dataHasher = Poseidon(13);
    for (var i = 0; i < 4; i++) {
        dataHasher.inputs[i * 2] <== x[i][0];
        dataHasher.inputs[i * 2 + 1] <== x[i][1];
        dataHasher.inputs[8 + i] <== y[i];
    }
    dataHasher.inputs[12] <== dataSalt;
    dataCommitment === dataHasher.out;

    component modelHasher = Poseidon(3);
    modelHasher.inputs[0] <== wAfter[0];
    modelHasher.inputs[1] <== wAfter[1];
    modelHasher.inputs[2] <== modelSalt;
    modelCommitment === modelHasher.out;
}

component main {public [dataCommitment, modelCommitment]} =
    ZeroKnowledgeLearning();
