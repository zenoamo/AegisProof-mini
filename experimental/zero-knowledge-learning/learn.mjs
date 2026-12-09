// SPDX-License-Identifier: GPL-3.0-or-later
// Zero-Knowledge Learning prototype: learn from private data starting
// from zero weights, and prove the update + separation without
// revealing the data or the model.  Development ceremony only:
// single contributor, not a production trusted setup.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "../../src/circomlib-poseidon.js";
import { ensureCircom } from "../../scripts/ensure-circom.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const buildDir = path.join(here, "build");
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const field = (v) => ((BigInt(v) % P) + P) % P;

// Private training data.  In a real deployment this never leaves the
// prover; here it is a fixed toy example so the run is reproducible.
const X = [[2, 1], [3, 2], [-2, -1], [-1, -3]];
const Y = [1, 1, -1, -1];
const dataSalt = 123456789n;
const modelSalt = 987654321n;

// Learning rule, from zero initial weights: w = sum_i y_i * x_i.
const w = [0, 1].map((j) => X.reduce((acc, xi, i) => acc + Y[i] * xi[j], 0));
const margins = X.map((xi, i) => Y[i] * (w[0] * xi[0] + w[1] * xi[1]));
console.log(`learned weights (private): [${w}]  margins: [${margins}]`);

const poseidon = await buildPoseidon();
const hash = (values) =>
  poseidon.F.toObject(poseidon(values.map((v) => field(v))));
const dataCommitment = hash([...X.flat(), ...Y, dataSalt]);
const modelCommitment = hash([...w, modelSalt]);
console.log(`dataCommitment  (public): ${dataCommitment}`);
console.log(`modelCommitment (public): ${modelCommitment}`);

fs.mkdirSync(buildDir, { recursive: true });
const circom = await ensureCircom();
const compile = spawnSync(circom, [
  path.join(here, "circuit.circom"), "--r1cs", "--wasm",
  "-l", path.join(root, "node_modules", "circomlib", "circuits"),
  "-o", buildDir,
], { encoding: "utf8" });
if (compile.status !== 0) {
  console.error(compile.stdout, compile.stderr);
  throw new Error("circom compilation failed");
}
const r1cs = path.join(buildDir, "circuit.r1cs");
const wasm = path.join(buildDir, "circuit_js", "circuit.wasm");
const info = await snarkjs.r1cs.info(r1cs);
console.log(`constraints: ${info.nConstraints}`);

const power = Math.floor(Math.log2(info.nConstraints)) + 1;
const ptau0 = path.join(buildDir, "pot_0000.ptau");
const ptau1 = path.join(buildDir, "pot_0001.ptau");
const ptauFinal = path.join(buildDir, "pot_final.ptau");
const zkey0 = path.join(buildDir, "zkl_0000.zkey");
const zkey = path.join(buildDir, "zkl.zkey");
const curve = await snarkjs.curves.getCurveFromName("bn128");
await snarkjs.powersOfTau.newAccumulator(curve, power, ptau0);
await snarkjs.powersOfTau.contribute(ptau0, ptau1, "zkl-dev", "zkl-dev-entropy");
await snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal);
await snarkjs.zKey.newZKey(r1cs, ptauFinal, zkey0);
await snarkjs.zKey.contribute(zkey0, zkey, "zkl-dev", "zkl-dev-entropy-2");
const vkey = await snarkjs.zKey.exportVerificationKey(zkey);

const input = {
  x: X.map((row) => row.map((v) => field(v).toString())),
  y: Y.map((v) => field(v).toString()),
  wAfter: w.map((v) => field(v).toString()),
  dataSalt: dataSalt.toString(),
  modelSalt: modelSalt.toString(),
  dataCommitment: dataCommitment.toString(),
  modelCommitment: modelCommitment.toString(),
};
const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
console.log(`publicSignals: [${publicSignals.join(", ")}]`);

const ok = await snarkjs.groth16.verify(vkey, publicSignals, proof);
console.log(`proof verifies: ${ok}`);

// Tampering with a public commitment must fail verification.
const tampered = [(BigInt(publicSignals[0]) + 1n).toString(), publicSignals[1]];
const tamperOk = await snarkjs.groth16.verify(vkey, tampered, proof);
console.log(`tampered commitment verifies: ${tamperOk}`);

if (!ok || tamperOk) process.exit(1);
console.log("zero-knowledge learning: OK (data and weights never revealed)");
process.exit(0);
