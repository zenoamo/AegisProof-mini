// SPDX-License-Identifier: GPL-3.0-or-later
// Zero-Knowledge Learning, secret-shared-witness experiment.
//
// Collaborative Groth16 proving in the spirit of Merces /
// collaborative SNARKs: the witness is additively secret-shared
// among 3 simulated parties and no party reconstructs it during
// proving.  Linear parts of Groth16 proving (the A/B/C/H
// multi-scalar multiplications, FFTs, QAP coefficient accumulation)
// are computed per-share and summed as group elements; the few
// genuinely nonlinear steps (QAP pointwise products, the r*s term)
// use Beaver-triple multiplication on shares.
//
// SIMULATION BOUNDARIES (see the boundary report): parties run in
// one process, Beaver triples come from a simulated dealer, and
// parts of witness extension are dealer-shared.  This is not a
// production MPC protocol and makes no claim of equivalent
// security.  Development ceremony only: single contributor.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";
import * as binFileUtils from "@iden3/binfileutils";
import { buildPoseidon } from "../../src/circomlib-poseidon.js";
import { ensureCircom } from "../../scripts/ensure-circom.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const buildDir = path.join(here, "build-mpc");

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
const PARTIES = 3;
const field = (v) => (((BigInt(v) % P) + P) % P);
const t0 = Date.now();
const lap = (label) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${label}`);
const randField = () => field(BigInt("0x" + randomBytes(32).toString("hex")));
// Inverse of the Montgomery radix R = 2^256 mod P.
const R_INV = (() => {
  let [a, b, x, y] = [2n ** 256n % P, P, 1n, 0n];
  while (b !== 0n) { const q = a / b; [a, b] = [b, a - q * b]; [x, y] = [y, x - q * y]; }
  return field(x);
})();

// ---------- data (dealer / data-owner role, simulation) ----------
// Crypto-random seed, never printed or stored, as in v3.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(randomInt(0, 2 ** 31));
const D = 4, N = 8;
const trueW = [2, -3, -1, 2];
let train, wFinal, margins;
for (;;) {
  train = [];
  while (train.length < N) {
    const x = Array.from({ length: D }, () => Math.floor(rng() * 9) - 4);
    const s = x.reduce((a, v, j) => a + v * trueW[j], 0);
    if (Math.abs(s) < 6) continue;
    train.push({ x, y: s > 0 ? 1 : -1 });
  }
  wFinal = Array.from({ length: D }, (_, j) =>
    train.reduce((a, { x, y }) => a + y * x[j], 0));
  margins = train.map(({ x, y }) =>
    y * x.reduce((a, v, j) => a + v * wFinal[j], 0));
  if (margins.every((m) => m >= 1)) break; // separable after one update
}
const threshold = 7; // exact correct count (8) stays private
const salt = BigInt("0x" + randomBytes(16).toString("hex"));
const poseidon = await buildPoseidon();
const hash = (values) =>
  poseidon.F.toObject(poseidon(values.map((v) => field(v))));
const pack = ({ x, y }) => {
  let p = 0n, mult = 1n;
  for (let j = 0; j < D; j++) { p += BigInt(x[j] + 4) * mult; mult *= 9n; }
  return 2n * p + BigInt(y + 1) * mult;
};
const dataCommitment = hash([...train.map(pack), salt]);
const modelCommitment = hash([...wFinal, salt]);
console.log(`public: dataCommitment, modelCommitment, threshold=${threshold}/${N}`);
console.log("exact correct count, data, weights, salt stay private");

// ---------- compile + development ceremony (cached) ----------
fs.mkdirSync(buildDir, { recursive: true });
const circom = await ensureCircom();
const compile = spawnSync(circom, [
  path.join(here, "circuit-mpc.circom"), "--r1cs", "--wasm", "--sym",
  "-l", path.join(root, "node_modules", "circomlib", "circuits"),
  "-o", buildDir,
], { encoding: "utf8" });
if (compile.status !== 0) {
  console.error(compile.stdout, compile.stderr);
  throw new Error("circom compilation failed");
}
const r1cs = path.join(buildDir, "circuit-mpc.r1cs");
const wasm = path.join(buildDir, "circuit-mpc_js", "circuit-mpc.wasm");
const info = await snarkjs.r1cs.info(r1cs);
lap(`compiled: ${info.nConstraints} constraints, ${info.nVars} wires, ` +
    `${info.nPubInputs} public inputs`);

const zkey = path.join(buildDir, "zklmpc.zkey");
const vkeyPath = path.join(buildDir, "zklmpc_vkey.json");
const manifestPath = path.join(buildDir, "ceremony-manifest.json");
const r1csHash = createHash("sha256").update(fs.readFileSync(r1cs)).digest("hex");
const manifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : null;
let vkey;
if (manifest?.r1csHash === r1csHash && fs.existsSync(zkey) &&
    fs.existsSync(vkeyPath) && process.env.ZKL_FORCE_CEREMONY !== "1") {
  vkey = JSON.parse(fs.readFileSync(vkeyPath, "utf8"));
  lap("ceremony cache hit: skipping setup");
} else {
  const curve0 = await snarkjs.curves.getCurveFromName("bn128");
  const power = Math.floor(Math.log2(info.nConstraints)) + 1;
  const ptau0 = path.join(buildDir, "pot_0000.ptau");
  const ptau1 = path.join(buildDir, "pot_0001.ptau");
  const ptauFinal = path.join(buildDir, "pot_final.ptau");
  await snarkjs.powersOfTau.newAccumulator(curve0, power, ptau0);
  await snarkjs.powersOfTau.contribute(ptau0, ptau1, "zklmpc-dev", "zklmpc-dev-entropy");
  await snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal);
  const zkey0 = path.join(buildDir, "zklmpc_0000.zkey");
  await snarkjs.zKey.newZKey(r1cs, ptauFinal, zkey0);
  await snarkjs.zKey.contribute(zkey0, zkey, "zklmpc-dev", "zklmpc-dev-entropy-2");
  vkey = await snarkjs.zKey.exportVerificationKey(zkey);
  writeFileAtomic(vkeyPath, JSON.stringify(vkey));
  writeFileAtomic(manifestPath, JSON.stringify({ r1csHash, power }, null, 2));
  lap("development ceremony done (artifacts cached)");
}

// ---------- witness (dealer role) and additive sharing ----------
const input = {
  x: train.map(({ x }) => x.map((v) => field(v).toString())),
  y: train.map(({ y }) => field(y).toString()),
  w: wFinal.map((v) => field(v).toString()),
  absMargin: margins.map((m) => Math.abs(m).toString()),
  correctBit: margins.map((m) => (m > 0 ? "1" : "0")),
  salt: salt.toString(),
  dataCommitment: dataCommitment.toString(),
  modelCommitment: modelCommitment.toString(),
  threshold: threshold.toString(),
};
const wtnsPath = path.join(buildDir, "witness.wtns");
await snarkjs.wtns.calculate(input, wasm, wtnsPath);
const witness = (await snarkjs.wtns.exportJson(wtnsPath)).map(BigInt);
if (fs.existsSync(wtnsPath)) fs.rmSync(wtnsPath, { force: true });
lap(`witness: ${witness.length} wires`);

// Additive shares mod r.  Wire 0 (constant 1) and public wires are
// held by party 0; every private wire is split into random shares
// so no single party's share vector determines any private value.
function shareScalarValue(v) {
  const s = new Array(PARTIES);
  let acc = field(v);
  for (let p = 1; p < PARTIES; p++) { s[p] = randField(); acc = field(acc - s[p]); }
  s[0] = acc;
  return s;
}

// ---------- collaborative Groth16 proving on shares ----------
const curve = await snarkjs.curves.getCurveFromName("bn128");
const Fr = curve.Fr, G1 = curve.G1, G2 = curve.G2;
const n8 = Fr.n8;

async function readZkey() {
  const { fd, sections } = await binFileUtils.readBinFile(zkey, "zkey", 2, 1 << 25, 1 << 23);
  await binFileUtils.startReadUniqueSection(fd, sections, 2);
  const n8q = await fd.readULE32();
  await binFileUtils.readBigInt(fd, n8q);
  const n8r = await fd.readULE32();
  await binFileUtils.readBigInt(fd, n8r);
  const zk = {};
  zk.nVars = await fd.readULE32();
  zk.nPublic = await fd.readULE32();
  zk.domainSize = await fd.readULE32();
  const readG1 = async () => G1.fromRprLEM(await fd.read(G1.F.n8 * 2), 0);
  const readG2 = async () => G2.fromRprLEM(await fd.read(G2.F.n8 * 2), 0);
  zk.vk_alpha_1 = await readG1();
  zk.vk_beta_1 = await readG1();
  zk.vk_beta_2 = await readG2();
  zk.vk_gamma_2 = await readG2();
  zk.vk_delta_1 = await readG1();
  zk.vk_delta_2 = await readG2();
  await binFileUtils.endReadSection(fd);
  zk.coeffs = await binFileUtils.readSection(fd, sections, 4);
  zk.basesA = await binFileUtils.readSection(fd, sections, 5);
  zk.basesB1 = await binFileUtils.readSection(fd, sections, 6);
  zk.basesB2 = await binFileUtils.readSection(fd, sections, 7);
  zk.basesC = await binFileUtils.readSection(fd, sections, 8);
  zk.basesH = await binFileUtils.readSection(fd, sections, 9);
  await fd.close();
  return zk;
}
const zk = await readZkey();
lap(`zkey: nVars=${zk.nVars} nPublic=${zk.nPublic} domainSize=${zk.domainSize}`);

// Beaver multiplication of shared scalars (simulated triple dealer).
let beaverCount = 0;
function beaverMul(xs, ys) {
  beaverCount++;
  const a = randField(), b = randField(), c = field(a * b);
  const as = shareScalar(a), bs = shareScalar(b), cs = shareScalar(c);
  let d = 0n, e = 0n;
  for (let p = 0; p < PARTIES; p++) {
    d = field(d + xs[p] - as[p]);
    e = field(e + ys[p] - bs[p]);
  }
  return cs.map((cp, p) =>
    field(cp + d * bs[p] + e * as[p] + (p === 0 ? d * e : 0n)));
}
function shareScalar(v) {
  const s = new Array(PARTIES);
  let acc = field(v);
  for (let p = 1; p < PARTIES; p++) { s[p] = randField(); acc = field(acc - s[p]); }
  s[0] = acc;
  return s;
}
const shareVecMul = (X, Y) => {
  const out = X.map((x, i) => beaverMul(x, Y[i]));
  return out;
};

// MSM scalars are plain little-endian field elements (as in the
// witness file); FFT buffers are Montgomery-form Fr elements.
function sharesToBuffer(vec) {
  const buf = new Uint8Array(vec.length * n8);
  vec.forEach((v, i) => {
    let x = field(v);
    for (let k = 0; k < n8; k++) { buf[i * n8 + k] = Number(x & 0xffn); x >>= 8n; }
  });
  return buf;
}
function sharesToFrBuffer(vec) {
  const buf = new Uint8Array(vec.length * n8);
  vec.forEach((v, i) => buf.set(Fr.e(field(v)), i * n8));
  return buf;
}
function bufferToShares(buf) {
  const out = [];
  for (let i = 0; i < buf.length / n8; i++) {
    out.push(Fr.toObject(buf.slice(i * n8, i * n8 + n8)));
  }
  return out;
}

// Per-party QAP accumulation: A_T/B_T evaluations are linear in the
// witness, so each party accumulates from its own shares only.
function buildABShares(shares) {
  const sCoef = 4 * 3 + n8;
  const nCoef = (zk.coeffs.byteLength - 4) / sCoef;
  const A = Array.from({ length: PARTIES },
    () => new Array(zk.domainSize).fill(0n));
  const B = Array.from({ length: PARTIES },
    () => new Array(zk.domainSize).fill(0n));
  for (let i = 0; i < nCoef; i++) {
    const off = 4 + i * sCoef;
    const dv = new DataView(zk.coeffs.buffer, zk.coeffs.byteOffset + off, sCoef);
    const m = dv.getUint32(0, true);
    const c = dv.getUint32(4, true);
    const s = dv.getUint32(8, true);
    // Coeffs are stored as value * R^2 (so snarkjs can Fr.mul them
    // against plain witness scalars); Fr.toObject only removes one
    // factor of R, so divide out the other.
    const coef = field(Fr.toObject(zk.coeffs.slice(off + 12, off + 12 + n8)) * R_INV);
    const target = m === 0 ? A : B;
    for (let p = 0; p < PARTIES; p++) {
      target[p][c] = field(target[p][c] + coef * shares[p][s]);
    }
  }
  return { A, B, nCoef };
}

// Linear FFT pipeline per party, mirroring snarkjs groth16_prove.
async function oddEvals(partyVec) {
  const power = Math.log2(zk.domainSize);
  const inc = power === Fr.s ? Fr.shift : Fr.w[power + 1];
  let buf = await Fr.ifft(sharesToFrBuffer(partyVec));
  buf = await Fr.batchApplyKey(buf, Fr.e(1), inc);
  buf = await Fr.fft(buf);
  return bufferToShares(buf);
}

async function collaborativeProve(shares) {
  const { A, B, nCoef } = buildABShares(shares);
  // C_T = A_T * B_T pointwise: Beaver multiplication per point.
  const aByPoint = A[0].map((_, i) => A.map((party) => party[i]));
  const bByPoint = B[0].map((_, i) => B.map((party) => party[i]));
  const cByPoint = shareVecMul(aByPoint, bByPoint);
  const C = Array.from({ length: PARTIES },
    (_, p) => cByPoint.map((pt) => pt[p]));

  const Aodd = [], Bodd = [], Codd = [];
  for (let p = 0; p < PARTIES; p++) {
    Aodd.push(await oddEvals(A[p]));
    Bodd.push(await oddEvals(B[p]));
    Codd.push(await oddEvals(C[p]));
  }
  // h(odd) = Aodd*Bodd - Codd (snarkjs joinABC; the Z(odd) = -2
  // factor is absorbed into the H bases in the proving key).
  const aoByPoint = Aodd[0].map((_, i) => Aodd.map((party) => party[i]));
  const boByPoint = Bodd[0].map((_, i) => Bodd.map((party) => party[i]));
  const prodByPoint = shareVecMul(aoByPoint, boByPoint);
  const H = Array.from({ length: PARTIES },
    (_, p) => prodByPoint.map((pt, i) => field(pt[p] - Codd[p][i])));

  // Per-party MSMs summed as group elements.
  const msm = async (G, bases, vecs) => {
    let acc = null;
    for (let p = 0; p < PARTIES; p++) {
      const part = await G.multiExpAffine(bases, sharesToBuffer(vecs[p]));
      acc = acc === null ? part : G.add(acc, part);
    }
    return acc;
  };
  let pi_a = await msm(G1, zk.basesA, shares);
  let pib1 = await msm(G1, zk.basesB1, shares);
  let pi_b = await msm(G2, zk.basesB2, shares);
  const cShares = shares.map((s) => s.slice(zk.nPublic + 1));
  let pi_c = await msm(G1, zk.basesC, cShares);
  const resH = await msm(G1, zk.basesH, H);
  pi_c = G1.add(pi_c, resH);

  // Shared randomness r, s: no party knows either in full.
  const rShares = shareScalar(randField());
  const sShares = shareScalar(randField());
  pi_a = G1.add(pi_a, zk.vk_alpha_1);
  for (let p = 0; p < PARTIES; p++) {
    pi_a = G1.add(pi_a, G1.timesFr(zk.vk_delta_1, Fr.e(rShares[p])));
  }
  pi_b = G2.add(pi_b, zk.vk_beta_2);
  pib1 = G1.add(pib1, zk.vk_beta_1);
  for (let p = 0; p < PARTIES; p++) {
    pi_b = G2.add(pi_b, G2.timesFr(zk.vk_delta_2, Fr.e(sShares[p])));
    pib1 = G1.add(pib1, G1.timesFr(zk.vk_delta_1, Fr.e(sShares[p])));
  }
  for (let p = 0; p < PARTIES; p++) {
    pi_c = G1.add(pi_c, G1.timesFr(pi_a, Fr.e(sShares[p])));
    pi_c = G1.add(pi_c, G1.timesFr(pib1, Fr.e(rShares[p])));
  }
  const rsShares = beaverMul(rShares, sShares);
  for (let p = 0; p < PARTIES; p++) {
    pi_c = G1.add(pi_c,
      G1.timesFr(zk.vk_delta_1, Fr.e(field(-rsShares[p]))));
  }

  const toProof = (G, pt) =>
    G.toObject(G.toAffine(pt)).map((v) =>
      Array.isArray(v) ? v.map(String) : String(v));
  return {
    proof: {
      pi_a: toProof(G1, pi_a),
      pi_b: toProof(G2, pi_b),
      pi_c: toProof(G1, pi_c),
      protocol: "groth16",
      curve: "bn128",
    },
    nCoef,
  };
}

// ---------- MPC witness extension on shares ----------
// Private inputs are additively shared by the data-owner (dealer)
// role; from there the learning update, margins, packing and both
// Poseidon commitments are evaluated on shares (linear operations
// locally, multiplications via Beaver triples).  Only the
// non-arithmetic auxiliary witness -- absMargin/correctBit and the
// bit decompositions -- is dealer-shared, because deriving it needs
// comparison/bit-extraction protocols this experiment does not
// implement.  That is a stated simulation boundary.
const wireOf = new Map();
for (const line of fs.readFileSync(
    path.join(buildDir, "circuit-mpc.sym"), "utf8").split("\n")) {
  if (!line) continue;
  const parts = line.split(",");
  const wire = Number(parts[1]);
  if (wire >= 0) wireOf.set(parts[3], wire);
}
const poseidonConsts = JSON.parse(fs.readFileSync(path.join(
  root, "node_modules", "circomlibjs", "src",
  "poseidon_constants_opt.json"), "utf8"));
const sAdd = (a, b) => a.map((v, p) => field(v + b[p]));
const sAddConst = (a, c) => a.map((v, p) => field(v + (p === 0 ? c : 0n)));
const sMulConst = (a, c) => a.map((v) => field(v * c));
const sLin = (coeffs, list) => {
  let acc = [0n, 0n, 0n];
  coeffs.forEach((c, i) => { acc = sAdd(acc, sMulConst(list[i], c)); });
  return acc;
};

function mpcWitnessExtension() {
  const byWire = new Array(witness.length).fill(null);
  const stats = { public: 0, inputShared: 0, mpcComputed: 0, dealerAux: 0 };
  const dealerNames = [];
  const setWire = (name, shares, source) => {
    const wire = wireOf.get(name);
    if (wire === undefined || byWire[wire] !== null) return;
    byWire[wire] = shares;
    stats[source]++;
    if (source === "dealerAux") dealerNames.push(name);
  };
  const sigma = (prefix, x) => {
    const x2 = beaverMul(x, x);
    const x4 = beaverMul(x2, x2);
    const out = beaverMul(x4, x);
    setWire(`${prefix}.in`, x, "mpcComputed");
    setWire(`${prefix}.in2`, x2, "mpcComputed");
    setWire(`${prefix}.in4`, x4, "mpcComputed");
    setWire(`${prefix}.out`, out, "mpcComputed");
    return out;
  };
  const poseidonShares = (prefix, inputs) => {
    const t = inputs.length + 1;
    const nRoundsP = [56, 57, 56, 60, 60, 63, 64, 63, 60, 66, 60, 65, 70, 60, 64, 68][t - 2];
    const C = poseidonConsts.C[t - 2].map(BigInt);
    const S = poseidonConsts.S[t - 2].map(BigInt);
    const M = poseidonConsts.M[t - 2].map((row) => row.map(BigInt));
    const Pm = poseidonConsts.P[t - 2].map((row) => row.map(BigInt));
    const pEx = `${prefix}.pEx`;
    inputs.forEach((s, i) => {
      setWire(`${prefix}.inputs[${i}]`, s, "mpcComputed");
      setWire(`${pEx}.inputs[${i}]`, s, "mpcComputed");
    });
    setWire(`${pEx}.initialState`, [0n, 0n, 0n], "mpcComputed");
    const ark = (r, offset, state) => state.map((s, j) => {
      const out = sAddConst(s, C[offset + j]);
      setWire(`${pEx}.ark[${r}].in[${j}]`, s, "mpcComputed");
      setWire(`${pEx}.ark[${r}].out[${j}]`, out, "mpcComputed");
      return out;
    });
    const mix = (r, mat, state) => state.map((_, i) => {
      const out = sLin(mat.map((row) => row[i]), state);
      setWire(`${pEx}.mix[${r}].in[${i}]`, state[i], "mpcComputed");
      setWire(`${pEx}.mix[${r}].out[${i}]`, out, "mpcComputed");
      return out;
    });
    let state = ark(0, 0, [[0n, 0n, 0n], ...inputs]);
    for (let r = 0; r < 3; r++) {
      state = state.map((s, j) => sigma(`${pEx}.sigmaF[${r}][${j}]`, s));
      state = ark(r + 1, (r + 1) * t, state);
      state = mix(r, M, state);
    }
    state = state.map((s, j) => sigma(`${pEx}.sigmaF[3][${j}]`, s));
    state = ark(4, 4 * t, state);
    state = mix(3, Pm, state);
    for (let r = 0; r < nRoundsP; r++) {
      const sig = sigma(`${pEx}.sigmaP[${r}]`, state[0]);
      const mixSIn = [sAddConst(sig, C[5 * t + r]), ...state.slice(1)];
      mixSIn.forEach((s, j) =>
        setWire(`${pEx}.mixS[${r}].in[${j}]`, s, "mpcComputed"));
      const base = (2 * t - 1) * r;
      state = mixSIn.map((s, i) => {
        const out = i === 0
          ? sLin(S.slice(base, base + t), mixSIn)
          : sAdd(s, sMulConst(mixSIn[0], S[base + t + i - 1]));
        setWire(`${pEx}.mixS[${r}].out[${i}]`, out, "mpcComputed");
        return out;
      });
    }
    for (let r = 0; r < 3; r++) {
      state = state.map((s, j) => sigma(`${pEx}.sigmaF[${4 + r}][${j}]`, s));
      state = ark(5 + r, 5 * t + nRoundsP + r * t, state);
      state = mix(4 + r, M, state);
    }
    state = state.map((s, j) => sigma(`${pEx}.sigmaF[7][${j}]`, s));
    state.forEach((s, j) =>
      setWire(`${pEx}.mixLast[0].in[${j}]`, s, "mpcComputed"));
    const out = sLin(M.map((row) => row[0]), state);
    setWire(`${pEx}.mixLast[0].out`, out, "mpcComputed");
    setWire(`${pEx}.out[0]`, out, "mpcComputed");
    setWire(`${prefix}.out`, out, "mpcComputed");
    return out;
  };

  // Public wires and constant.
  byWire[0] = [1n, 0n, 0n]; stats.public++;
  for (const [name, value] of [
    ["main.dataCommitment", dataCommitment],
    ["main.modelCommitment", modelCommitment],
    ["main.threshold", BigInt(threshold)],
  ]) setWire(name, [field(value), 0n, 0n], "public");

  // Input sharing (data-owner role).
  const xS = train.map(({ x }) => x.map((v) => shareScalarValue(v)));
  const yS = train.map(({ y }) => shareScalarValue(y));
  const saltS = shareScalarValue(salt);
  xS.forEach((row, i) => row.forEach((s, j) =>
    setWire(`main.x[${i}][${j}]`, s, "inputShared")));
  yS.forEach((s, i) => setWire(`main.y[${i}]`, s, "inputShared"));
  setWire("main.salt", saltS, "inputShared");

  // Dealer-shared auxiliary witness (comparison / bit extraction).
  const absS = margins.map((m) => shareScalarValue(Math.abs(m)));
  const bitS = margins.map((m) => shareScalarValue(m > 0 ? 1 : 0));
  absS.forEach((s, i) => setWire(`main.absMargin[${i}]`, s, "dealerAux"));
  bitS.forEach((s, i) => setWire(`main.correctBit[${i}]`, s, "dealerAux"));
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < 12; k++) {
      const name = `main.marginBits[${i}].out[${k}]`;
      const wire = wireOf.get(name);
      if (wire !== undefined) {
        setWire(name, shareScalarValue(witness[wire]), "dealerAux");
      }
    }
  }
  for (let k = 0; k < 4; k++) {
    const name = `main.thresholdBits.out[${k}]`;
    const wire = wireOf.get(name);
    if (wire !== undefined) {
      setWire(name, shareScalarValue(witness[wire]), "dealerAux");
    }
  }

  // Learning update, margins, packing: evaluated on shares.
  const updS = train.map((_, i) => wFinal.map((_, j) => {
    const prod = beaverMul(yS[i], xS[i][j]);
    setWire(`main.updProd[${i}][${j}]`, prod, "mpcComputed");
    return prod;
  }));
  const wS = wFinal.map((_, j) => {
    let acc = [0n, 0n, 0n];
    for (let i = 0; i < N; i++) acc = sAdd(acc, updS[i][j]);
    setWire(`main.w[${j}]`, acc, "mpcComputed");
    return acc;
  });
  const packedS = train.map((_, i) => {
    let acc = [0n, 0n, 0n];
    let mult = 1n;
    for (let j = 0; j < D; j++) {
      acc = sAdd(acc, sMulConst(sAddConst(xS[i][j], 4n), 2n * mult));
      mult *= 9n;
    }
    acc = sAdd(acc, sMulConst(sAddConst(yS[i], 1n), mult));
    setWire(`main.packed[${i}]`, acc, "mpcComputed");
    return acc;
  });
  for (let i = 0; i < N; i++) {
    let score = [0n, 0n, 0n];
    for (let j = 0; j < D; j++) {
      const prod = beaverMul(wS[j], xS[i][j]);
      setWire(`main.scoreProd[${i}][${j}]`, prod, "mpcComputed");
      score = sAdd(score, prod);
    }
    setWire(`main.score[${i}]`, score, "mpcComputed");
    const margin = beaverMul(yS[i], score);
    setWire(`main.margin[${i}]`, margin, "mpcComputed");
    const ca = beaverMul(bitS[i], absS[i]);
    setWire(`main.ca[${i}]`, ca, "mpcComputed");
    setWire(`main.marginBits[${i}].in`, sAddConst(absS[i], -1n), "mpcComputed");
  }
  let correctSum = [0n, 0n, 0n];
  for (let i = 0; i < N; i++) correctSum = sAdd(correctSum, bitS[i]);
  setWire("main.thresholdBits.in",
    sAddConst(correctSum, -BigInt(threshold)), "mpcComputed");

  poseidonShares("main.dataHash", [...packedS, saltS]);
  poseidonShares("main.modelHash", [...wS, saltS]);

  // Anything not covered above is dealer-shared and reported.
  const unset = [];
  for (let i = 0; i < witness.length; i++) {
    if (byWire[i] === null) {
      byWire[i] = shareScalarValue(witness[i]);
      stats.dealerAux++;
      unset.push(i);
    }
  }
  // Harness-only reconstruction check (not part of the protocol):
  // shares must sum to the witness the circuit expects.
  for (let i = 0; i < witness.length; i++) {
    const sum = field(byWire[i][0] + byWire[i][1] + byWire[i][2]);
    if (sum !== field(witness[i])) {
      throw new Error(`share reconstruction mismatch at wire ${i}`);
    }
  }
  const shares = Array.from({ length: PARTIES },
    (_, p) => byWire.map((s) => s[p]));
  return { shares, stats, unsetCount: unset.length };
}

const publicSignals = [
  dataCommitment.toString(), modelCommitment.toString(), String(threshold),
];

const extStart = Date.now();
const { shares, stats: extStats, unsetCount } = mpcWitnessExtension();
const extMs = Date.now() - extStart;
lap(`MPC witness extension in ${extMs}ms: ${JSON.stringify(extStats)} ` +
    `(uncovered wires dealer-shared: ${unsetCount})`);
const proveStart = Date.now();
const { proof, nCoef } = await collaborativeProve(shares);
const proveMs = Date.now() - proveStart;
lap(`collaborative proof generated in ${proveMs}ms ` +
    `(QAP coeffs=${nCoef}, Beaver multiplications=${beaverCount})`);
const ok = await snarkjs.groth16.verify(vkey, publicSignals, proof);
lap(`collaborative proof verifies: ${ok}`);

// Tamper 1: one party's share of a private wire is altered.
const tamperedShares = shares.map((s) => [...s]);
tamperedShares[1][info.nPubInputs + 1] =
  field(tamperedShares[1][info.nPubInputs + 1] + 1n);
const { proof: tamperedProof } = await collaborativeProve(tamperedShares);
const tamperShareOk =
  await snarkjs.groth16.verify(vkey, publicSignals, tamperedProof);
lap(`tampered-share proof verifies: ${tamperShareOk}`);

// Tamper 2: public commitment altered.
const tamperedPublic = [...publicSignals];
tamperedPublic[0] = field(BigInt(tamperedPublic[0]) + 1n).toString();
const tamperPublicOk =
  await snarkjs.groth16.verify(vkey, tamperedPublic, proof);
lap(`tampered public commitment verifies: ${tamperPublicOk}`);

// Baseline: ordinary single-party proving for timing comparison.
const baseStart = Date.now();
const { proof: baseProof } = await snarkjs.groth16.prove(zkey, wtnsPath);
const baseMs = Date.now() - baseStart;
const baseOk = await snarkjs.groth16.verify(vkey, publicSignals, baseProof);
lap(`single-party baseline verifies: ${baseOk} (${baseMs}ms)`);

const report = {
  constraints: info.nConstraints,
  wires: info.nVars,
  publicInputs: info.nPubInputs,
  domainSize: zk.domainSize,
  parties: PARTIES,
  witnessExtension: extStats,
  witnessExtensionMs: extMs,
  beaverMultiplications: beaverCount,
  collaborativeProveMs: proveMs,
  singlePartyProveMs: baseMs,
  verifies: ok,
  tamperedShareVerifies: tamperShareOk,
  tamperedPublicVerifies: tamperPublicOk,
};
fs.writeFileSync(path.join(buildDir, "mpc-report.json"),
  JSON.stringify(report, null, 2));
console.log(`report: ${JSON.stringify(report)}`);
await curve.terminate();
if (!ok || tamperShareOk || tamperPublicOk || !baseOk) process.exit(1);
console.log("zero-knowledge learning MPC mini: OK");
