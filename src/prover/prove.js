// SPDX-License-Identifier: GPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as snarkjs from "snarkjs";
import { PROJECT_ROOT, SCHEMA, VERSION } from "../constants.js";
import { InputError, ProofError } from "../errors.js";
import { isCanonicalFieldString, parseFieldElement } from "../field.js";
import { checkIntegrity } from "../integrity/check.js";
import { writeFileExclusiveAtomic } from "../integrity/safe-write.js";
import { enqueueProve } from "../snark-runtime.js";
import { enforceTrustIfProduction } from "../trust-anchor.js";

const silentLogger = {
  info() {},
  log() {},
  debug() {},
  warn() {},
  error() {},
};

function parseWitness(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InputError("入力オブジェクトが不正です");
  }
  parseFieldElement(input.secret, "secret");
  parseFieldElement(input.commitment, "commitment");
  return {
    secret: input.secret,
    commitment: input.commitment,
  };
}

function asFieldString(value) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" && isCanonicalFieldString(value)) return value;
  throw new ProofError("public signal の形式が不正です", "SCHEMA");
}

function toEnvelope(proof, publicSignals, commitment) {
  if (!Array.isArray(publicSignals) || publicSignals.length !== 1) {
    throw new ProofError("publicSignals の本数が不正です", "SCHEMA");
  }
  const normalized = [asFieldString(publicSignals[0])];
  if (BigInt(normalized[0]) !== BigInt(commitment)) {
    throw new ProofError("public signal が commitment と一致しません", "SCHEMA");
  }
  if (!proof || proof.protocol !== "groth16" || proof.curve !== "bn128") {
    throw new ProofError("証明オブジェクトの形式が不正です", "SCHEMA");
  }
  return {
    version: VERSION,
    schema: SCHEMA,
    protocol: "groth16",
    curve: "bn254",
    publicSignals: normalized,
    proof,
  };
}

async function proveUnlocked(parsed, root, options) {
  if (await enforceTrustIfProduction(root, options) !== true) {
    throw new ProofError("本番モードの信頼アンカー検証に失敗しました", "TRUST");
  }
  const integrity = await checkIntegrity(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aegisproof-mini-prove-"));
  const wasmPath = path.join(dir, "circuit.wasm");
  const zkeyPath = path.join(dir, "circuit.zkey");
  fs.writeFileSync(wasmPath, integrity.artifactBytes["circuit.wasm"]);
  fs.writeFileSync(zkeyPath, integrity.artifactBytes["circuit.zkey"]);
  let generated;
  try {
    generated = await snarkjs.groth16.fullProve(
      { secret: parsed.secret, commitment: parsed.commitment },
      wasmPath,
      zkeyPath,
      silentLogger,
    );
  } catch (err) {
    const raw = String(err && err.message ? err.message : "");
    if (/Assert Failed|Error in template|constraint/i.test(raw)) {
      throw new ProofError("制約を満たさない入力です", "CONSTRAINT");
    }
    throw new ProofError("証明の生成に失敗しました");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return toEnvelope(generated.proof, generated.publicSignals, parsed.commitment);
}

export function prove(input, root = PROJECT_ROOT, options = {}) {
  try {
    const parsed = parseWitness(input);
    return enqueueProve(() => proveUnlocked(parsed, root, options));
  } catch (err) {
    return Promise.reject(err);
  }
}

export async function proveToFile(input, outputPath, root = PROJECT_ROOT, options = {}) {
  const envelope = await prove(input, root, options);
  writeFileExclusiveAtomic(outputPath, `${JSON.stringify(envelope, null, 2)}\n`, 0o600, options.validateOutput);
  return envelope;
}
