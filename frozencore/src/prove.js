// SPDX-License-Identifier: GPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as snarkjs from "snarkjs";
import { sha256Bytes } from "../../src/integrity/hash.js";
import { readRegularFile } from "../../src/integrity/safe-read.js";
import { isCanonicalFieldString } from "../../src/field.js";
import { enqueueProve } from "../../src/snark-runtime.js";
import { ARTIFACTS, PRODUCTION, PROJECT_ROOT, PUBLIC_SIGNALS, SCHEMA, VERSION } from "./constants.js";
import { InputError, ProofError } from "./errors.js";
import { statementFromParts } from "./statement.js";
import {
  LEGACY_STATEMENT_R1CS,
  LEGACY_STATEMENT_VK,
  LEGACY_STATEMENT_ZKEY,
  assertDistinctFromLegacy,
  refuseProductionFallback,
} from "./keys.js";

const silentLogger = {
  info() {},
  log() {},
  debug() {},
  warn() {},
  error() {},
};

function artifactPath(name) {
  return path.join(PROJECT_ROOT, ARTIFACTS[name]);
}

export function assertArtifacts() {
  const manifestPath = artifactPath("manifest");
  if (!fs.existsSync(manifestPath)) throw new ProofError("FrozenCore の manifest がありません", "ARTIFACT");
  const manifestRead = readRegularFile(manifestPath, 1024 * 1024);
  if (manifestRead.status !== "ok") throw new ProofError("FrozenCore の manifest を安全に読めません", "ARTIFACT");
  const manifest = JSON.parse(manifestRead.bytes.toString("utf8"));
  if (manifest.production !== false || manifest.version !== VERSION || manifest.schema !== SCHEMA) {
    throw new ProofError("FrozenCore の manifest がこの版と一致しません", "ARTIFACT");
  }
  if (manifest.circuit?.publicInputs !== PUBLIC_SIGNALS.length) {
    throw new ProofError("manifest の公開入力数が 30 ではありません", "ARTIFACT");
  }
  if (manifest.circuit?.programVersionPinned !== true || manifest.ceremony?.production !== false) {
    throw new ProofError("statement の開発用 manifest が programVersion 固定の開発用セットアップではありません", "ARTIFACT");
  }
  if (manifest.ceremony?.contributors !== 1) {
    throw new ProofError("statement のセレモニー記録が開発用の単一貢献者ではありません", "ARTIFACT");
  }
  const limits = { "statement.wasm": 128 * 1024 * 1024, "statement.r1cs": 256 * 1024 * 1024, "statement.zkey": 512 * 1024 * 1024, "statement.vk": 1024 * 1024, "statement.ptau": 512 * 1024 * 1024 };
  const openedArtifacts = {};
  for (const name of Object.keys(limits)) {
    const opened = readRegularFile(artifactPath(name), limits[name]);
    if (opened.status !== "ok" || sha256Bytes(opened.bytes) !== manifest.artifacts[name]) {
      throw new ProofError(`${name} が manifest と一致しないか、サイズ上限を超えています`, "ARTIFACT");
    }
    openedArtifacts[name] = opened.bytes;
  }
  const vk = JSON.parse(openedArtifacts["statement.vk"].toString("utf8"));
  if (vk.protocol !== "groth16" || vk.curve !== "bn128" || vk.nPublic !== 30 || vk.IC?.length !== 31) {
    throw new ProofError("FrozenCore の検証鍵が 30 公開入力の Groth16 ではありません", "ARTIFACT");
  }
  assertDistinctFromLegacy("statement.r1cs", LEGACY_STATEMENT_R1CS);
  assertDistinctFromLegacy("statement.zkey", LEGACY_STATEMENT_ZKEY);
  assertDistinctFromLegacy("statement.vk", LEGACY_STATEMENT_VK);
  return manifest;
}

function applyOverrides(witness, overrides) {
  if (!overrides) return witness;
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new InputError("上書きが不正です");
  }
  const next = { ...witness };
  for (const [key, value] of Object.entries(overrides)) {
    if (!PUBLIC_SIGNALS.includes(key)) throw new InputError("公開信号以外は上書きできません");
    if (typeof value !== "string" || !isCanonicalFieldString(value)) {
      throw new InputError(`${key} の上書きが正規のフィールド要素ではありません`);
    }
    next[key] = value;
  }
  return next;
}

export async function prove(parts, options = {}) {
  refuseProductionFallback(options.mode);
  const manifest = assertArtifacts();
  const statement = await statementFromParts(parts);
  const witness = applyOverrides(statement.witness, options.publicOverrides);
  const expected = PUBLIC_SIGNALS.map((name) => witness[name]);
  const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), "aegis-frozencore-statement-"));
  const wasmPath = path.join(snapshotDir, "statement.wasm");
  const zkeyPath = path.join(snapshotDir, "statement.zkey");
  try {
    for (const [name, target] of [["statement.wasm", wasmPath], ["statement.zkey", zkeyPath]]) {
      const opened = readRegularFile(artifactPath(name), name.endsWith(".wasm") ? 128 * 1024 * 1024 : 512 * 1024 * 1024);
      if (opened.status !== "ok" || sha256Bytes(opened.bytes) !== manifest.artifacts[name]) {
        throw new ProofError(`${name} が snapshot 時点で manifest と一致しません`, "ARTIFACT");
      }
      fs.writeFileSync(target, opened.bytes, { mode: 0o600, flag: "wx" });
    }
  } catch (error) {
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    throw error;
  }
  let taskStarted = false;
  let result;
  try {
    result = await enqueueProve(async () => {
      taskStarted = true;
      try {
        return await snarkjs.groth16.fullProve(witness, wasmPath, zkeyPath, silentLogger);
      } finally {
        fs.rmSync(snapshotDir, { recursive: true, force: true });
      }
    });
  } catch (error) {
    if (!taskStarted) fs.rmSync(snapshotDir, { recursive: true, force: true });
    throw error;
  }
  const publicSignals = result.publicSignals.map((value) => {
    const text = typeof value === "bigint" ? value.toString() : String(value);
    if (!isCanonicalFieldString(text)) throw new ProofError("公開信号の形式が不正です", "SCHEMA");
    return text;
  });
  if (publicSignals.length !== 30 || publicSignals.join(",") !== expected.join(",")) {
    throw new ProofError("公開信号が仕様の順序と一致しません", "SCHEMA");
  }
  if (result.proof?.protocol !== "groth16" || result.proof?.curve !== "bn128") {
    throw new ProofError("証明オブジェクトの形式が不正です", "SCHEMA");
  }
  return {
    schema: SCHEMA,
    version: VERSION,
    production: PRODUCTION,
    proofSystem: "groth16",
    curve: "bn254",
    signalNames: [...PUBLIC_SIGNALS],
    publicSignals,
    proof: result.proof,
  };
}
