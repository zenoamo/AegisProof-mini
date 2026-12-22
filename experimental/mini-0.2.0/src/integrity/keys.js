// SPDX-License-Identifier: GPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as snarkjs from "snarkjs";
import { ARTIFACTS, BASELINE_REL, BN254_SCALAR_FIELD, PROJECT_ROOT, PUBLIC_SIGNALS } from "../constants.js";
import { IntegrityError } from "../errors.js";
import { parseJsonStrict } from "../../../../src/json.js";
import { readRegularFile } from "../../../../src/integrity/safe-read.js";
import { checkIntegrity } from "./check.js";

const silent = { info() {}, log() {}, debug() {}, warn() {}, error() {} };

function fail(message) {
  throw new IntegrityError(message);
}

function canonicalVerificationKey(vk) {
  return JSON.stringify({
    protocol: vk.protocol,
    curve: vk.curve,
    nPublic: vk.nPublic,
    vk_alpha_1: vk.vk_alpha_1,
    vk_beta_2: vk.vk_beta_2,
    vk_gamma_2: vk.vk_gamma_2,
    vk_delta_2: vk.vk_delta_2,
    vk_alphabeta_12: vk.vk_alphabeta_12,
    IC: vk.IC,
  });
}

function readVerificationKey(root) {
  let vk;
  try {
    const opened = readRegularFile(path.join(root, ARTIFACTS["verification_key.json"]));
    if (opened.status !== "ok") fail("verification_key.json を解釈できません");
    vk = parseJsonStrict(opened.bytes.toString("utf8"));
  } catch {
    fail("verification_key.json を解釈できません");
  }
  if (!vk || vk.protocol !== "groth16" || vk.curve !== "bn128" || vk.nPublic !== PUBLIC_SIGNALS.length) {
    fail("verification key が Groth16 / bn128 / nPublic=5 ではありません");
  }
  if (!Array.isArray(vk.IC) || vk.IC.length !== vk.nPublic + 1) {
    fail("verification key の IC 長が nPublic と一致しません");
  }
  return vk;
}

function assertBinding(manifest) {
  const binding = manifest.binding;
  if (binding === undefined) return;
  if (!binding || typeof binding !== "object" || Array.isArray(binding)) {
    fail("manifest の binding が不正です");
  }
  if (binding.circuitSource !== "circuit/main.circom") fail("binding の回路パスが一致しません");
  if (binding.r1cs !== ARTIFACTS["circuit.r1cs"]) fail("binding の r1cs パスが一致しません");
  if (binding.zkey !== ARTIFACTS["circuit.zkey"]) fail("binding の zkey パスが一致しません");
  if (binding.verificationKey !== ARTIFACTS["verification_key.json"]) {
    fail("binding の verification key パスが一致しません");
  }
  if (binding.protocol !== "groth16" || binding.curve !== "bn254" || binding.snarkjsCurveName !== "bn128") {
    fail("binding の証明系が Groth16/BN254 ではありません");
  }
  if (binding.nPublic !== PUBLIC_SIGNALS.length) fail("binding の nPublic が 5 ではありません");
}

function assertCircuitInfo(info, manifest) {
  if (!info || info.prime?.toString() !== BN254_SCALAR_FIELD.toString()) {
    fail("R1CS のスカラー体が BN254 ではありません");
  }
  if (info.nConstraints !== manifest.circuit?.constraints) fail("制約数が manifest と一致しません");
  if (info.nPrvInputs !== manifest.circuit?.privateInputs) fail("秘密入力の数が manifest と一致しません");
  if (info.nPubInputs !== manifest.circuit?.publicInputs) fail("公開入力の数が manifest と一致しません");
  if (info.nOutputs !== 0 || info.nPubInputs !== PUBLIC_SIGNALS.length || info.nPrvInputs !== 2) {
    fail("公開信号は 5 個、秘密信号は 2 個である必要があります");
  }
  if (!samePublicSignals(manifest.circuit?.publicSignals)) {
    fail("manifest の publicSignals が仕様の順序と一致しません");
  }
}

function samePublicSignals(values) {
  if (!Array.isArray(values) || values.length !== PUBLIC_SIGNALS.length) return false;
  return PUBLIC_SIGNALS.every((name, index) => values[index] === name);
}

function assertBaseline(root, report) {
  const baselinePath = path.join(root, BASELINE_REL);
  const baselineRead = readRegularFile(baselinePath);
  if (baselineRead.status === "missing") fail("baseline.json が見つかりません");
  if (baselineRead.status !== "ok") fail("baseline.json を解釈できません");
  let baseline;
  try {
    baseline = parseJsonStrict(baselineRead.bytes.toString("utf8"));
  } catch {
    fail("baseline.json を解釈できません");
  }
  if (baseline.manifestSha256 !== report.manifestSha256) {
    fail("baseline の manifest.sha256 が現在の manifest と一致しません");
  }
  if (baseline.nPublic !== report.nPublic) fail("baseline の nPublic が一致しません");
  if (baseline.circuit?.constraints !== report.constraints) fail("baseline の制約数が一致しません");
  if (baseline.circuit?.privateInputs !== report.privateInputs) fail("baseline の秘密入力数が一致しません");
  if (baseline.circuit?.publicInputs !== report.publicInputs) fail("baseline の公開入力数が一致しません");
  if (!samePublicSignals(baseline.circuit?.publicSignals)) {
    fail("baseline の publicSignals が仕様の順序と一致しません");
  }
  if (baseline.proofSystem?.protocol !== "groth16" || baseline.proofSystem?.curve !== "bn254") {
    fail("baseline の証明系が Groth16/BN254 ではありません");
  }
  if (baseline.proofSystem?.snarkjsCurveName !== "bn128") fail("baseline の snarkjs 曲線名が bn128 ではありません");
  if (baseline.ceremony?.production !== false || baseline.ceremony?.contributors !== 1) {
    fail("baseline が single-contributor development ceremony の記録ではありません");
  }
  for (const name of Object.keys(ARTIFACTS)) {
    if (baseline.artifacts?.[name] !== report.artifacts[name]) {
      fail(`baseline の ${name} ハッシュが一致しません`);
    }
    if (baseline.files?.[name]?.bytes !== report.files[name].bytes) {
      fail(`baseline の ${name} サイズが一致しません`);
    }
  }
}

export async function checkArtifactBinding(root = PROJECT_ROOT) {
  const integrity = await checkIntegrity(root);
  const manifest = integrity.manifest;
  assertBinding(manifest);
  if (!manifest.files) fail("manifest の files がありません");
  if (manifest.ceremony?.contributors !== 1) fail("manifest の contributors が 1 ではありません");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aegisproof-mini-020-bind-"));
  const r1csPath = path.join(dir, "circuit.r1cs");
  const zkeyPath = path.join(dir, "circuit.zkey");
  fs.writeFileSync(r1csPath, integrity.artifactBytes["circuit.r1cs"]);
  fs.writeFileSync(zkeyPath, integrity.artifactBytes["circuit.zkey"]);
  let info;
  let exported;
  try {
    info = await snarkjs.r1cs.info(r1csPath, silent);
    exported = await snarkjs.zKey.exportVerificationKey(zkeyPath, silent);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assertCircuitInfo(info, manifest);

  const stored = parseJsonStrict(integrity.artifactBytes["verification_key.json"].toString("utf8"));
  if (!stored || stored.protocol !== "groth16" || stored.curve !== "bn128" || stored.nPublic !== PUBLIC_SIGNALS.length) {
    fail("verification key が Groth16 / bn128 / nPublic=5 ではありません");
  }
  if (!Array.isArray(stored.IC) || stored.IC.length !== stored.nPublic + 1) {
    fail("verification key の IC 長が nPublic と一致しません");
  }
  if (canonicalVerificationKey(exported) !== canonicalVerificationKey(stored)) {
    fail("zkey から書き出した verification key が keys/verification_key.json と一致しません");
  }

  return {
    protocol: stored.protocol,
    curve: manifest.proofSystem.curve,
    snarkjsCurve: stored.curve,
    nPublic: stored.nPublic,
    constraints: info.nConstraints,
    privateInputs: info.nPrvInputs,
    publicInputs: info.nPubInputs,
    artifacts: integrity.artifacts,
    files: manifest.files,
    manifestSha256: integrity.manifestSha256,
    ceremony: {
      production: manifest.ceremony.production,
      contributors: manifest.ceremony.contributors,
    },
  };
}

export async function checkKeyBinding(root = PROJECT_ROOT) {
  const report = await checkArtifactBinding(root);
  assertBaseline(root, report);
  return report;
}
