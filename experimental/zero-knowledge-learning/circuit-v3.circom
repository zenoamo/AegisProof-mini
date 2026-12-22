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

template Signed32() {
    signal input in;
    component bits = Num2Bits(32);
    bits.in <== in + 2147483648;
}

// Zero-Knowledge Learning v3: threshold-only public accuracy.
//
// 64 private training samples, 128 private test samples, 8 features,
// 16 epochs of fixed-point batch gradient descent on squared loss,
// starting from exactly zero weights (fixed by the circuit: no prior
// knowledge can be smuggled in).
//
//   score_i   = W . x_i                       (W scaled by 256)
//   error_i   = score_i - 256 * y_i
//   G_j       = sum_i error_i * x_i[j]
//   W'_j      = W_j - floor(G_j / 512)
//
// Public:  trainCommitment, testCommitment, modelCommitment,
//          trainThreshold, testThreshold
// Exact correct counts stay private; the proof only shows each count
// meets its public threshold (one bit of accuracy information).
// Private: all data, all intermediate weights, quotients/remainders,
//          margins, salts.
//
// The proof shows the committed model is exactly what 16 epochs of
// the stated rule produce from zero on the committed training data,
// and that it classifies at least trainThreshold/64 training and
// testThreshold/128 held-out samples correctly.  Data, weights, and
// exact accuracy are never revealed.

template ZeroKnowledgeLearningV3() {
    var N = 64;
    var M = 128;
    var D = 8;
    var T = 16;

    signal input x[N][D];
    signal input y[N];
    signal input tx[M][D];
    signal input ty[M];
    signal input w[T + 1][D];
    signal input q[T][D];
    signal input r[T][D];
    signal input trainAbsMargin[N];
    signal input trainCorrectBit[N];
    signal input testAbsMargin[M];
    signal input testCorrectBit[M];
    signal input trainSalt;
    signal input testSalt;
    signal input modelSalt;
    signal input trainCommitment;
    signal input testCommitment;
    signal input modelCommitment;
    signal input trainThreshold;
    signal input testThreshold;

    // Labels are exactly +1 or -1. Features stay in [-4, 4].
    component trainFeatureRange[N][D];
    component testFeatureRange[M][D];
    for (var i = 0; i < N; i++) {
        y[i] * y[i] === 1;
        for (var j = 0; j < D; j++) {
            trainFeatureRange[i][j] = FeatureRange();
            trainFeatureRange[i][j].in <== x[i][j];
        }
    }
    for (var i = 0; i < M; i++) {
        ty[i] * ty[i] === 1;
        for (var j = 0; j < D; j++) {
            testFeatureRange[i][j] = FeatureRange();
            testFeatureRange[i][j].in <== tx[i][j];
        }
    }

    // Import-free: initial weights are zero, fixed by the circuit.
    for (var j = 0; j < D; j++) { w[0][j] === 0; }

    // ---- 16 epochs of fixed-point batch gradient descent ----
    signal scoreProd[T][N][D];
    signal score[T][N];
    signal error[T][N];
    signal gradProd[T][N][D];
    signal grad[T][D];
    component remainderBits[T][D];
    component quotientRange[T][D];
    component gradRange[T][D];
    component weightRange[T][D];

    for (var t = 0; t < T; t++) {
        for (var i = 0; i < N; i++) {
            var s = 0;
            for (var j = 0; j < D; j++) {
                scoreProd[t][i][j] <== w[t][j] * x[i][j];
                s += scoreProd[t][i][j];
            }
            score[t][i] <== s;
            error[t][i] <== score[t][i] - 256 * y[i];
            for (var j = 0; j < D; j++) {
                gradProd[t][i][j] <== error[t][i] * x[i][j];
            }
        }
        for (var j = 0; j < D; j++) {
            var g = 0;
            for (var i = 0; i < N; i++) { g += gradProd[t][i][j]; }
            grad[t][j] <== g;
            // floor division by 512, via quotient + bounded remainder
            grad[t][j] === 512 * q[t][j] + r[t][j];
            remainderBits[t][j] = Num2Bits(9);
            remainderBits[t][j].in <== r[t][j];
            quotientRange[t][j] = Signed32();
            quotientRange[t][j].in <== q[t][j];
            gradRange[t][j] = Signed32();
            gradRange[t][j].in <== grad[t][j];
            w[t + 1][j] === w[t][j] - q[t][j];
            weightRange[t][j] = Signed32();
            weightRange[t][j].in <== w[t + 1][j];
        }
    }

    // ---- Accuracy of the final model, train and held-out test ----
    signal trainScoreProd[N][D];
    signal trainMargin[N];
    signal trainCA[N];
    component trainMarginBits[N];
    var trainSum = 0;
    for (var i = 0; i < N; i++) {
        var s = 0;
        for (var j = 0; j < D; j++) {
            trainScoreProd[i][j] <== w[T][j] * x[i][j];
            s += trainScoreProd[i][j];
        }
        trainMargin[i] <== y[i] * s;
        trainCorrectBit[i] * (trainCorrectBit[i] - 1) === 0;
        trainCA[i] <== trainCorrectBit[i] * trainAbsMargin[i];
        trainMargin[i] === 2 * trainCA[i] - trainAbsMargin[i];
        trainMarginBits[i] = Num2Bits(16);
        trainMarginBits[i].in <== trainAbsMargin[i] - 1;
        trainSum += trainCorrectBit[i];
    }
    component trainThresholdBits = Num2Bits(7);
    trainThresholdBits.in <== trainSum - trainThreshold;
    component trainThresholdRange = Num2Bits(7);
    trainThresholdRange.in <== trainThreshold;
    component trainThresholdUpper = LessEqThan(7);
    trainThresholdUpper.in[0] <== trainThreshold;
    trainThresholdUpper.in[1] <== 64;
    trainThresholdUpper.out === 1;

    signal testScoreProd[M][D];
    signal testMargin[M];
    signal testCA[M];
    component testMarginBits[M];
    var testSum = 0;
    for (var i = 0; i < M; i++) {
        var s = 0;
        for (var j = 0; j < D; j++) {
            testScoreProd[i][j] <== w[T][j] * tx[i][j];
            s += testScoreProd[i][j];
        }
        testMargin[i] <== ty[i] * s;
        testCorrectBit[i] * (testCorrectBit[i] - 1) === 0;
        testCA[i] <== testCorrectBit[i] * testAbsMargin[i];
        testMargin[i] === 2 * testCA[i] - testAbsMargin[i];
        testMarginBits[i] = Num2Bits(16);
        testMarginBits[i].in <== testAbsMargin[i] - 1;
        testSum += testCorrectBit[i];
    }
    component testThresholdBits = Num2Bits(8);
    testThresholdBits.in <== testSum - testThreshold;
    component testThresholdRange = Num2Bits(8);
    testThresholdRange.in <== testThreshold;
    component testThresholdUpper = LessEqThan(8);
    testThresholdUpper.in[0] <== testThreshold;
    testThresholdUpper.in[1] <== 128;
    testThresholdUpper.out === 1;

    // ---- Commitments ----
    // Each sample is packed into one field element (features offset by
    // +4 in base 8, label bit on top), then Poseidon-hashed in groups.
    signal trainPacked[N];
    for (var i = 0; i < N; i++) {
        var p = 0;
        var mult = 1;
        for (var j = 0; j < D; j++) {
            p += (x[i][j] + 4) * mult;
            mult *= 9;
        }
        // (y + 1) / 2 is the label bit; 2 * packed keeps it integral.
        trainPacked[i] <== 2 * p + (y[i] + 1) * mult;
    }
    component trainGroupHash[8];
    for (var g = 0; g < 8; g++) {
        trainGroupHash[g] = Poseidon(8);
        for (var k = 0; k < 8; k++) {
            trainGroupHash[g].inputs[k] <== trainPacked[g * 8 + k];
        }
    }
    component trainRoot = Poseidon(9);
    for (var g = 0; g < 8; g++) {
        trainRoot.inputs[g] <== trainGroupHash[g].out;
    }
    trainRoot.inputs[8] <== trainSalt;
    trainCommitment === trainRoot.out;

    signal testPacked[M];
    for (var i = 0; i < M; i++) {
        var p = 0;
        var mult = 1;
        for (var j = 0; j < D; j++) {
            p += (tx[i][j] + 4) * mult;
            mult *= 9;
        }
        testPacked[i] <== 2 * p + (ty[i] + 1) * mult;
    }
    component testGroupHash[16];
    for (var g = 0; g < 16; g++) {
        testGroupHash[g] = Poseidon(8);
        for (var k = 0; k < 8; k++) {
            testGroupHash[g].inputs[k] <== testPacked[g * 8 + k];
        }
    }
    component testRoot = Poseidon(16);
    for (var g = 0; g < 16; g++) {
        testRoot.inputs[g] <== testGroupHash[g].out;
    }
    component testSalted = Poseidon(2);
    testSalted.inputs[0] <== testRoot.out;
    testSalted.inputs[1] <== testSalt;
    testCommitment === testSalted.out;

    component modelHasher = Poseidon(9);
    for (var j = 0; j < D; j++) {
        modelHasher.inputs[j] <== w[T][j];
    }
    modelHasher.inputs[8] <== modelSalt;
    modelCommitment === modelHasher.out;
}

component main {public [trainCommitment, testCommitment, modelCommitment,
                        trainThreshold, testThreshold]} =
    ZeroKnowledgeLearningV3();
