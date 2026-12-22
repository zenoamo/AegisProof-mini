// SPDX-License-Identifier: GPL-3.0-or-later
// Zero-Knowledge Learning v3: 64 private training samples, 128 private
// test samples, 8 features, 16 epochs of fixed-point batch gradient
// descent from zero weights, proven in one Groth16 proof.
// Development ceremony only: single contributor, not production.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "../../src/circomlib-poseidon.js";
import { ensureCircom } from "../../scripts/ensure-circom.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const buildDir = path.join(here, "build-v3");

// Write through a private, exclusive temporary file and atomically rename it
// into place. This avoids following a pre-existing symlink at the destination
// and prevents readers from observing a partially written cache artifact.
function writeFileAtomic(filePath, data) {
  const tempDir = fs.mkdtempSync(path.join(path.dirname(filePath), ".aegis-write-"));
  const tempPath = path.join(tempDir, path.basename(filePath));
  try {
    fs.writeFileSync(tempPath, data, { encoding: "utf8", flag: "wx", mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const field = (v) => (((BigInt(v) % P) + P) % P).toString();
const t0 = Date.now();
const lap = (label) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${label}`);
// Per-phase bottleneck report: start/end wall time, duration, and
// peak RSS sampled at phase end (resourceUsage maxrss is the
// process peak so far, in KiB on Linux).
const phases = [];
async function phase(name, fn) {
  const start = new Date();
  const result = await fn();
  const end = new Date();
  const entry = {
    name,
    start: start.toISOString(),
    end: end.toISOString(),
    durationMs: end - start,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
  };
  phases.push(entry);
  console.log(
    `[phase] ${name}: ${(entry.durationMs / 1000).toFixed(1)}s ` +
    `peakRSS ${(entry.peakRssBytes / 1048576).toFixed(0)}MiB`);
  return result;
}

// Private data from a crypto-random seed that is never printed or
// stored: nobody can regenerate the dataset from public information.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(randomInt(0, 2 ** 31));
const D = 8, N = 64, M = 128, T = 16;
const trueW = [2, -3, -3, 2, -1, -2, -2, -2];
function gen(n) {
  const data = [];
  while (data.length < n) {
    const x = Array.from({ length: D }, () => Math.floor(rng() * 9) - 4);
    const s = x.reduce((a, v, j) => a + v * trueW[j], 0);
    if (Math.abs(s) < 6) continue;
    let y = s > 0 ? 1 : -1;
    if (rng() < 0.05) y = -y;
    data.push({ x, y });
  }
  return data;
}
const train = gen(N);
const test = gen(M);

// Fixed-point batch gradient descent from zero weights.
const wHistory = [Array(D).fill(0)];
const qHistory = [];
const rHistory = [];
for (let t = 0; t < T; t++) {
  const w = wHistory[t];
  const G = Array(D).fill(0);
  for (const { x, y } of train) {
    const e = x.reduce((a, v, j) => a + v * w[j], 0) - 256 * y;
    for (let j = 0; j < D; j++) G[j] += e * x[j];
  }
  const q = G.map((g) => Math.floor(g / 512));
  const r = G.map((g, j) => g - 512 * q[j]);
  qHistory.push(q);
  rHistory.push(r);
  wHistory.push(w.map((v, j) => v - q[j]));
}
const wFinal = wHistory[T];
const evaluate = (data) => data.map(({ x, y }) => {
  const margin = y * x.reduce((a, v, j) => a + v * wFinal[j], 0);
  return { margin, correct: margin > 0 ? 1 : 0 };
});
const trainEval = evaluate(train);
const testEval = evaluate(test);
const trainCorrect = trainEval.reduce((a, e) => a + e.correct, 0);
const testCorrect = testEval.reduce((a, e) => a + e.correct, 0);
// Final weights stay private: not printed.
const trainThreshold = 58; // >= 90% of 64
const testThreshold = 109; // >= 85% of 128
console.log(`public thresholds: train >= ${trainThreshold}/${N}, test >= ${testThreshold}/${M}`);
console.log("exact accuracy stays private");

// Commitments, mirroring the circuit's packing exactly.
const poseidon = await buildPoseidon();
const hash = (values) =>
  poseidon.F.toObject(poseidon(values.map((v) => BigInt(field(v)))));
const pack = ({ x, y }) => {
  let p = 0n, mult = 1n;
  for (let j = 0; j < D; j++) { p += BigInt(x[j] + 4) * mult; mult *= 9n; }
  return 2n * p + BigInt(y + 1) * mult;
};
const groupHash = (packed) => {
  const groups = [];
  for (let g = 0; g < packed.length / 8; g++) {
    groups.push(hash(packed.slice(g * 8, g * 8 + 8)));
  }
  return groups;
};
const randSalt = () => BigInt('0x' + randomBytes(16).toString('hex'));
const trainSalt = randSalt(), testSalt = randSalt(), modelSalt = randSalt();
const trainCommitment = hash([...groupHash(train.map(pack)), trainSalt]);
const testCommitment = hash([hash(groupHash(test.map(pack))), testSalt]);
const modelCommitment = hash([...wFinal, modelSalt]);
console.log(`trainCommitment: ${trainCommitment}`);
console.log(`testCommitment:  ${testCommitment}`);
console.log(`modelCommitment: ${modelCommitment}`);

fs.mkdirSync(buildDir, { recursive: true });
const circom = await ensureCircom();
const compileStart = new Date();
const compile = spawnSync(circom, [
  path.join(here, "circuit-v3.circom"), "--r1cs", "--wasm",
  "-l", path.join(root, "node_modules", "circomlib", "circuits"),
  "-o", buildDir,
], { encoding: "utf8" });
if (compile.status !== 0) {
  console.error(compile.stdout, compile.stderr);
  throw new Error("circom compilation failed");
}
const r1cs = path.join(buildDir, "circuit-v3.r1cs");
const wasm = path.join(buildDir, "circuit-v3_js", "circuit-v3.wasm");
const info = await snarkjs.r1cs.info(r1cs);
phases.push({
  name: "circuit compile",
  start: compileStart.toISOString(),
  end: new Date().toISOString(),
  durationMs: Date.now() - compileStart.getTime(),
  peakRssBytes: process.resourceUsage().maxRSS * 1024,
});
lap(`compiled: ${info.nConstraints} constraints, ${info.nVars} wires`);

const power = Math.floor(Math.log2(info.nConstraints)) + 1;
const ptau0 = path.join(buildDir, "pot_0000.ptau");
const ptau1 = path.join(buildDir, "pot_0001.ptau");
const ptauFinal = fs.existsSync(path.join(here, "build-v2", "pot_final.ptau"))
  ? path.join(here, "build-v2", "pot_final.ptau")
  : path.join(buildDir, "pot_final.ptau");
const zkey0 = path.join(buildDir, "zkl3_0000.zkey");
const zkey = path.join(buildDir, "zkl3.zkey");
const vkeyPath = path.join(buildDir, "zkl3_vkey.json");
const manifestPath = path.join(buildDir, "ceremony-manifest.json");
// The ceremony dominates runtime (~37 min in Codespaces) while proof
// generation takes seconds. Cache its artifacts, keyed by the r1cs
// hash, so repeat runs skip straight to proving. Set
// ZKL_FORCE_CEREMONY=1 to redo it from scratch.
const r1csHash = createHash("sha256").update(fs.readFileSync(r1cs)).digest("hex");
const manifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  : null;
const cacheHit =
  process.env.ZKL_FORCE_CEREMONY !== "1" &&
  manifest?.r1csHash === r1csHash &&
  fs.existsSync(zkey) &&
  fs.existsSync(vkeyPath);
let vkey;
if (cacheHit) {
  vkey = JSON.parse(fs.readFileSync(vkeyPath, "utf8"));
  lap("ceremony cache hit: skipping setup");
} else if (process.env.ZKL_FORCE_CEREMONY !== "1" && fs.existsSync(zkey)) {
  // Adopt artifacts from a previous run in this build directory:
  // export the verification key and record the manifest so later
  // runs take the cache-hit path. If the circuit changed, proving
  // will fail loudly; rerun with ZKL_FORCE_CEREMONY=1 then.
  vkey = await snarkjs.zKey.exportVerificationKey(zkey);
  writeFileAtomic(vkeyPath, JSON.stringify(vkey));
  writeFileAtomic(manifestPath, JSON.stringify({ r1csHash, power }, null, 2));
  lap("adopted existing ceremony artifacts: skipping setup");
} else {
  const curve = await snarkjs.curves.getCurveFromName("bn128");
  if (process.env.ZKL_FORCE_CEREMONY !== "1" && fs.existsSync(ptauFinal)) {
    lap("reusing existing pot_final.ptau");
  } else {
    await phase("ptau newAccumulator", () => snarkjs.powersOfTau.newAccumulator(curve, power, ptau0));
    await phase("ptau contribute", () => snarkjs.powersOfTau.contribute(ptau0, ptau1, "zkl3-dev", "zkl3-dev-entropy"));
    await phase("ptau preparePhase2", () => snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal));
    lap("powers of tau done");
  }
  await phase("zkey newZKey", () => snarkjs.zKey.newZKey(r1cs, ptauFinal, zkey0));
  await phase("zkey contribute", () => snarkjs.zKey.contribute(zkey0, zkey, "zkl3-dev", "zkl3-dev-entropy-2"));
  vkey = await snarkjs.zKey.exportVerificationKey(zkey);
  writeFileAtomic(vkeyPath, JSON.stringify(vkey));
  writeFileAtomic(manifestPath, JSON.stringify({ r1csHash, power }, null, 2));
  lap("development ceremony done (artifacts cached)");
}

const input = {
  x: train.map(({ x }) => x.map(field)),
  y: train.map(({ y }) => field(y)),
  tx: test.map(({ x }) => x.map(field)),
  ty: test.map(({ y }) => field(y)),
  w: wHistory.map((row) => row.map(field)),
  q: qHistory.map((row) => row.map(field)),
  r: rHistory.map((row) => row.map(field)),
  trainAbsMargin: trainEval.map((e) => field(Math.abs(e.margin))),
  trainCorrectBit: trainEval.map((e) => e.correct.toString()),
  testAbsMargin: testEval.map((e) => field(Math.abs(e.margin))),
  testCorrectBit: testEval.map((e) => e.correct.toString()),
  trainSalt: trainSalt.toString(),
  testSalt: testSalt.toString(),
  modelSalt: modelSalt.toString(),
  trainCommitment: trainCommitment.toString(),
  testCommitment: testCommitment.toString(),
  modelCommitment: modelCommitment.toString(),
  trainThreshold: trainThreshold.toString(),
  testThreshold: testThreshold.toString(),
};
const wtnsPath = path.join(buildDir, "witness.wtns");
await phase("witness generation", () =>
  snarkjs.wtns.calculate(input, wasm, wtnsPath));
const { proof, publicSignals } = await phase("proof generation", () =>
  snarkjs.groth16.prove(zkey, wtnsPath));
lap("proof generated");
console.log(`publicSignals: [${publicSignals.join(", ")}]`);
console.log(`proof size: ${JSON.stringify(proof).length} bytes (JSON)`);

const ok = await phase("proof verification", () =>
  snarkjs.groth16.verify(vkey, publicSignals, proof));
lap(`proof verifies: ${ok}`);
const tampered = [...publicSignals];
tampered[4] = "129"; // impossible test threshold
const tamperOk = await snarkjs.groth16.verify(vkey, tampered, proof);
console.log(`impossible threshold verifies: ${tamperOk}`);

const report = {
  constraints: info.nConstraints,
  wires: info.nVars,
  publicInputs: info.nPubInputs,
  privateInputs: info.nPrvInputs,
  zkeyBytes: fs.existsSync(zkey) ? fs.statSync(zkey).size : null,
  proofBytes: JSON.stringify(proof).length,
  phases,
};
fs.writeFileSync(
  path.join(buildDir, "timing-report.json"),
  JSON.stringify(report, null, 2));
console.log(`timing report: ${JSON.stringify(report)}`);
if (fs.existsSync(wtnsPath)) fs.rmSync(wtnsPath, { force: true });
if (!ok || tamperOk) process.exit(1);
console.log("zero-knowledge learning v3: OK");
process.exit(0);
