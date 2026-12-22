#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  ARTIFACTS,
  BASELINE_REL,
  MANIFEST_REL,
  MAX_INPUT_BYTES,
  MAX_PROOF_BYTES,
  ML_DSA_ALGORITHM,
  ML_DSA_CONTEXT,
  PROJECT_ROOT,
  VERSION,
} from "../constants.js";
import { AuthenticityError, InputError, IntegrityError, ProofError } from "../errors.js";
import { poseidonCommitment } from "../commitment.js";
import { parseFieldElement } from "../field.js";
import { checkIntegrity } from "../integrity/check.js";
import { trustAnchorDigest } from "../integrity/hash.js";
import { checkArtifactBinding, checkKeyBinding } from "../integrity/keys.js";
import { parseJsonStrict } from "../../../../src/json.js";
import { readRegularFile } from "../../../../src/integrity/safe-read.js";
import { proveToFile } from "../prover/prove.js";
import { verify } from "../verifier/verify.js";
import {
  fromHex,
  generateKeyPair,
  signDigest,
  toHex,
  verifyDigest,
} from "../authenticity/mldsa.js";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";

const PROTECTED = new Set([
  ...Object.values(ARTIFACTS),
  MANIFEST_REL,
  "artifacts/manifest.sha256",
  "circuit/main.circom",
]);

const REPO_ROOT = path.resolve(PROJECT_ROOT, "..", "..");
const PROTECTED_PREFIXES = [
  "src/",
  "circuit/",
  "keys/",
  "artifacts/",
  "docs/",
  "scripts/",
  "tests/",
  "experimental/",
  "frozencore/",
  ".github/",
];

function helpText() {
  return `aegisproof-mini ${VERSION}

実験用の最小証明・検証・完全性ツールです。AegisProof v2 ではありません。

使い方:
  aegisproof-mini prove --input <file> --output <file>
  aegisproof-mini verify --proof <file>
  aegisproof-mini integrity
  aegisproof-mini key-info
  aegisproof-mini keys-check
  aegisproof-mini test
  aegisproof-mini commit --secret-file <file>
  aegisproof-mini sign --public-key-out <file> --signature-out <file> [--secret-key-out <file>]
  aegisproof-mini authenticity --public-key <file> --signature <file>
`;
}

function fail(message, code) {
  console.error(message);
  process.exit(code);
}

function options(args, spec) {
  try {
    return parseArgs({ args, options: spec, strict: true }).values;
  } catch {
    fail(helpText(), 4);
  }
}

function readJson(file, maxBytes, invalidMessage) {
  const opened = readRegularFile(file, maxBytes);
  if (opened.status !== "ok") fail(invalidMessage, 4);
  try {
    return parseJsonStrict(opened.bytes.toString("utf8"));
  } catch {
    fail(invalidMessage, 4);
  }
}

function pathIdentity(file) {
  if (typeof file !== "string" || file.length === 0 || file.includes("\0")) {
    const error = new Error("protected output");
    error.code = "PROTECTED_OUTPUT";
    throw error;
  }
  const resolved = path.resolve(file);
  if (process.platform === "win32") {
    const withoutDrive = /^[a-zA-Z]:/.test(resolved) ? resolved.slice(2) : resolved;
    if (withoutDrive.includes(":")) {
      const error = new Error("protected output");
      error.code = "PROTECTED_OUTPUT";
      throw error;
    }
  }
  let cursor = resolved;
  const missing = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.push(path.basename(cursor));
    cursor = parent;
  }
  let real = cursor;
  try {
    real = fs.realpathSync.native(cursor);
  } catch {
    real = cursor;
  }
  for (let index = missing.length - 1; index >= 0; index -= 1) {
    real = path.join(real, missing[index]);
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function assertSafeOutput(file) {
  let target;
  try {
    target = pathIdentity(file);
  } catch (err) {
    if (err && err.code === "PROTECTED_OUTPUT") fail("保護された成果物パスへは出力できません", 4);
    throw err;
  }
  const blocked = [...PROTECTED].map((rel) => pathIdentity(path.join(PROJECT_ROOT, rel)));
  if (blocked.includes(target) || target === pathIdentity(PROJECT_ROOT) || target === pathIdentity(REPO_ROOT)) {
    fail("保護された成果物パスへは出力できません", 4);
  }
  const rootIdentity = pathIdentity(REPO_ROOT);
  const rootPrefix = rootIdentity.endsWith(path.sep) ? rootIdentity : `${rootIdentity}${path.sep}`;
  if (target === rootIdentity || target.startsWith(rootPrefix)) {
    const relative = path.relative(REPO_ROOT, path.resolve(file)).replaceAll("\\", "/");
    if (PROTECTED_PREFIXES.some((prefix) => relative === prefix.slice(0, -1) || relative.startsWith(prefix))) {
      fail("保護された成果物パスへは出力できません", 4);
    }
    if (fs.existsSync(path.resolve(file))) {
      fail("リポジトリ内の既存ファイルは上書きできません", 4);
    }
  }
}

function assertSafeSecretOutput(file) {
  assertSafeOutput(file);
  if (!file.endsWith(".mldsa.sk")) fail("秘密鍵の出力先は .mldsa.sk で終わる必要があります", 4);
  const resolved = path.resolve(file);
  const relative = path.relative(REPO_ROOT, resolved);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    fail("秘密鍵はリポジトリの外へ書いてください", 4);
  }
}

function samePath(left, right) {
  try {
    return pathIdentity(left) === pathIdentity(right);
  } catch (err) {
    if (err && err.code === "PROTECTED_OUTPUT") fail("保護された成果物パスへは出力できません", 4);
    throw err;
  }
}

async function commandProve(args) {
  const flags = options(args, {
    input: { type: "string" },
    output: { type: "string" },
  });
  if (!flags.input || !flags.output) fail(helpText(), 4);
  if (samePath(flags.input, flags.output)) fail("入力と出力に同じパスは使えません", 4);
  assertSafeOutput(flags.output);
  const input = readJson(flags.input, MAX_INPUT_BYTES, "入力JSONを解釈できません");
  try {
    await proveToFile(input, flags.output);
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    if (err instanceof InputError || err instanceof ProofError) fail(err.message, 3);
    fail("証明の生成に失敗しました", 3);
  }
  console.log(`証明を書きました: ${flags.output}`);
}

async function commandVerify(args) {
  const flags = options(args, { proof: { type: "string" } });
  if (!flags.proof) fail(helpText(), 4);
  const envelope = readJson(flags.proof, MAX_PROOF_BYTES, "証明JSONを解釈できません");
  try {
    const ok = await verify(envelope);
    if (ok !== true) fail("検証に失敗しました", 1);
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("検証に失敗しました", 1);
  }
  console.log("検証に成功しました");
}

async function commandIntegrity(args) {
  if (args.length) fail(helpText(), 4);
  try {
    const result = await checkIntegrity();
    console.log("integrity: ok");
    for (const [name, hash] of Object.entries(result.artifacts)) {
      console.log(`${name} ${hash}`);
    }
    console.log(`manifest.sha256 ${result.manifestSha256}`);
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("完全性検証に失敗しました", 2);
  }
}

function printKeyReport(report) {
  console.log(`protocol ${report.protocol}`);
  console.log(`curve ${report.curve}`);
  console.log(`snarkjsCurve ${report.snarkjsCurve}`);
  console.log(`nPublic ${report.nPublic}`);
  console.log(`constraints ${report.constraints}`);
  console.log(`privateInputs ${report.privateInputs}`);
  console.log(`publicInputs ${report.publicInputs}`);
  console.log(`r1csSha256 ${report.artifacts["circuit.r1cs"]}`);
  console.log(`zkeySha256 ${report.artifacts["circuit.zkey"]}`);
  console.log(`verificationKeySha256 ${report.artifacts["verification_key.json"]}`);
  console.log(`wasmSha256 ${report.artifacts["circuit.wasm"]}`);
  console.log(`manifestSha256 ${report.manifestSha256}`);
  console.log("ceremony single-contributor development. production=false");
  console.log("note setup entropy destruction is not established by this command");
}

async function commandKeyInfo(args) {
  if (args.length) fail(helpText(), 4);
  try {
    printKeyReport(await checkArtifactBinding());
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("鍵情報の確認に失敗しました", 2);
  }
}

async function commandKeysCheck(args) {
  if (args.length) fail(helpText(), 4);
  try {
    const report = await checkKeyBinding();
    console.log("keys: ok");
    printKeyReport(report);
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("鍵の対応確認に失敗しました", 2);
  }
}

function commandTest(args) {
  if (args.length) fail(helpText(), 4);
  const child = spawnSync(process.execPath, ["--test", "--test-force-exit", "tests/**/*.test.js"], {
    cwd: PROJECT_ROOT,
    stdio: "inherit",
  });
  process.exit(child.status ?? 1);
}

async function commandCommit(args) {
  const flags = options(args, {
    secret: { type: "string" },
    "secret-file": { type: "string" },
  });
  if (flags.secret) fail("secret はプロセス引数では受け取りません。--secret-file を使ってください", 4);
  if (!flags["secret-file"]) fail(helpText(), 4);
  const opened = readRegularFile(flags["secret-file"], MAX_INPUT_BYTES);
  if (opened.status !== "ok") fail("secret ファイルを読めません", 4);
  let secret;
  try {
    secret = parseFieldElement(opened.bytes.toString("utf8").trim(), "secret");
  } catch (err) {
    if (err instanceof InputError) fail(err.message, 4);
    fail("commitment の計算に失敗しました", 4);
  }
  const commitment = await poseidonCommitment(secret);
  process.stdout.write(`${commitment}\n`);
}

function restrictSecretFile(file) {
  if (process.platform === "win32") {
    const user = process.env.USERNAME;
    if (!user) fail("秘密鍵ファイルの ACL を設定できません", 5);
    const result = spawnSync("icacls", [file, "/inheritance:r", "/grant:r", `${user}:(R,W)`], {
      windowsHide: true,
      encoding: "utf8",
    });
    if (result.status !== 0) fail("秘密鍵ファイルの ACL を設定できません", 5);
    return;
  }
  fs.chmodSync(file, 0o600);
}

function writeJson(file, value) {
  assertSafeOutput(file);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function writeSecretJson(file, value) {
  writeJson(file, value);
  restrictSecretFile(file);
}

async function commandSign(args) {
  const flags = options(args, {
    "public-key-out": { type: "string" },
    "signature-out": { type: "string" },
    "secret-key-out": { type: "string" },
  });
  if (!flags["public-key-out"] || !flags["signature-out"]) fail(helpText(), 4);
  let integrity;
  try {
    integrity = await checkIntegrity();
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("完全性検証に失敗しました", 2);
  }
  const { secretKey, publicKey } = generateKeyPair();
  const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
  if (baseline.status !== "ok") fail("baseline.json を読めません", 2);
  const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
  let signature;
  try {
    signature = signDigest(secretKey, digest);
  } catch (err) {
    if (err instanceof AuthenticityError) fail(err.message, 5);
    fail("署名に失敗しました", 5);
  }
  writeJson(flags["public-key-out"], {
    algorithm: ML_DSA_ALGORITHM,
    context: ML_DSA_CONTEXT,
    publicKey: toHex(publicKey),
  });
  writeJson(flags["signature-out"], {
    algorithm: ML_DSA_ALGORITHM,
    context: ML_DSA_CONTEXT,
    digest: toHex(digest),
    signature: toHex(signature),
  });
  if (flags["secret-key-out"]) {
    assertSafeSecretOutput(flags["secret-key-out"]);
    writeSecretJson(flags["secret-key-out"], {
      algorithm: ML_DSA_ALGORITHM,
      secretKey: toHex(secretKey),
    });
    console.error(`警告: 秘密鍵を書きました。コミットしないでください: ${flags["secret-key-out"]}`);
  }
  console.log(`公開鍵を書きました: ${flags["public-key-out"]}`);
  console.log(`署名を書きました: ${flags["signature-out"]}`);
}

async function commandAuthenticity(args) {
  const flags = options(args, {
    "public-key": { type: "string" },
    signature: { type: "string" },
  });
  if (!flags["public-key"] || !flags.signature) fail(helpText(), 4);
  let integrity;
  try {
    integrity = await checkIntegrity();
  } catch (err) {
    if (err instanceof IntegrityError) fail(err.message, 2);
    fail("完全性検証に失敗しました", 2);
  }
  const publicKeyFile = readJson(flags["public-key"], MAX_INPUT_BYTES, "公開鍵JSONを解釈できません");
  const signatureFile = readJson(flags.signature, MAX_PROOF_BYTES, "署名JSONを解釈できません");
  if (publicKeyFile.algorithm !== ML_DSA_ALGORITHM || signatureFile.algorithm !== ML_DSA_ALGORITHM) {
    fail("ML-DSA-87 以外の鍵または署名です", 5);
  }
  if (publicKeyFile.context !== ML_DSA_CONTEXT || signatureFile.context !== ML_DSA_CONTEXT) {
    fail("署名コンテキストが一致しません", 5);
  }
  let ok = false;
  try {
    const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
    if (baseline.status !== "ok") fail("baseline.json を読めません", 2);
    const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
    const publicKey = fromHex(publicKeyFile.publicKey, ml_dsa87.lengths.publicKey);
    const signature = fromHex(signatureFile.signature, ml_dsa87.lengths.signature);
    if (signatureFile.digest !== toHex(digest)) ok = false;
    else ok = verifyDigest(publicKey, signature, digest);
  } catch (err) {
    if (err instanceof AuthenticityError) fail("真正性検証に失敗しました", 5);
    ok = false;
  }
  if (ok !== true) fail("真正性検証に失敗しました", 5);
  console.log("authenticity: ok");
}

const [command, ...rest] = process.argv.slice(2);

if (!command || command === "help" || command === "--help" || command === "-h") {
  process.stdout.write(helpText());
  process.exit(command ? 0 : 4);
}

if (command === "--version" || command === "version") {
  console.log(VERSION);
  process.exit(0);
}

const commands = {
  prove: commandProve,
  verify: commandVerify,
  integrity: commandIntegrity,
  "key-info": commandKeyInfo,
  "keys-check": commandKeysCheck,
  test: commandTest,
  commit: commandCommit,
  sign: commandSign,
  authenticity: commandAuthenticity,
};

const handler = commands[command];
if (!handler) fail(helpText(), 4);

Promise.resolve()
  .then(() => handler(rest))
  .then(() => {
    process.exit(0);
  })
  .catch(() => {
    process.exit(1);
  });
