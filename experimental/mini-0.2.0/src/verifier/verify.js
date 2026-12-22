// SPDX-License-Identifier: GPL-3.0-or-later
import * as snarkjs from "snarkjs";
import { PROJECT_ROOT, PUBLIC_SIGNALS, SCHEMA, VERSION } from "../constants.js";
import { isCanonicalFieldString } from "../field.js";
import { checkIntegrity } from "../integrity/check.js";
import { hasForbiddenKey, parseJsonStrict } from "../../../../src/json.js";
import { enqueueVerify } from "../snark-runtime.js";

function isMiniVerificationKey(vkey) {
  return Boolean(
    vkey &&
      vkey.protocol === "groth16" &&
      vkey.curve === "bn128" &&
      vkey.nPublic === PUBLIC_SIGNALS.length &&
      Array.isArray(vkey.vk_alpha_1) &&
      Array.isArray(vkey.vk_beta_2) &&
      Array.isArray(vkey.vk_gamma_2) &&
      Array.isArray(vkey.vk_delta_2) &&
      Array.isArray(vkey.IC) &&
      vkey.IC.length === PUBLIC_SIGNALS.length + 1,
  );
}

function isGroth16Proof(proof) {
  const g1 = (values) => Array.isArray(values) && values.length === 3 && values.every((value) => isCanonicalFieldString(value));
  const g2 = (values) =>
    Array.isArray(values) &&
    values.length === 3 &&
    values.every((row) => Array.isArray(row) && row.length === 2 && row.every((value) => isCanonicalFieldString(value)));
  return Boolean(
    proof &&
      proof.protocol === "groth16" &&
      proof.curve === "bn128" &&
      g1(proof.pi_a) &&
      g2(proof.pi_b) &&
      g1(proof.pi_c),
  );
}

function isMiniPublicSignals(publicSignals) {
  if (!Array.isArray(publicSignals) || publicSignals.length !== PUBLIC_SIGNALS.length) return false;
  if (!publicSignals.every((value) => isCanonicalFieldString(value))) return false;
  if (BigInt(publicSignals[3]) > (1n << 128n) - 1n) return false;
  if (BigInt(publicSignals[4]) > (1n << 64n) - 1n) return false;
  return publicSignals.length === PUBLIC_SIGNALS.length;
}

// Cryptographic verification only. Disk integrity is enforced by verify().
export async function verifyGroth16(vkey, publicSignals, proof) {
  if (!isMiniVerificationKey(vkey)) return false;
  if (!isMiniPublicSignals(publicSignals)) return false;
  if (!isGroth16Proof(proof)) return false;
  return enqueueVerify(async () => {
    try {
      const ok = await snarkjs.groth16.verify(vkey, publicSignals, proof);
      return ok === true;
    } catch {
      return false;
    }
  });
}

function copyProof(proof) {
  return {
    protocol: proof.protocol,
    curve: proof.curve,
    pi_a: proof.pi_a.slice(0, 3),
    pi_b: proof.pi_b.slice(0, 3).map((row) => (Array.isArray(row) ? row.slice(0, 2) : row)),
    pi_c: proof.pi_c.slice(0, 3),
  };
}

export function readEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (hasForbiddenKey(value)) return null;
  if (value.version !== VERSION || value.schema !== SCHEMA) return null;
  if (value.protocol !== "groth16" || value.curve !== "bn254") return null;
  if (!isMiniPublicSignals(value.publicSignals) || !isGroth16Proof(value.proof)) return null;
  return {
    version: value.version,
    schema: value.schema,
    protocol: value.protocol,
    curve: value.curve,
    publicSignals: value.publicSignals.slice(),
    proof: copyProof(value.proof),
  };
}

export async function verify(envelope, root = PROJECT_ROOT) {
  const parsed = readEnvelope(envelope);
  if (!parsed) return false;
  const integrity = await checkIntegrity(root);
  let vkey;
  try {
    vkey = parseJsonStrict(integrity.artifactBytes["verification_key.json"].toString("utf8"));
  } catch {
    return false;
  }
  return verifyGroth16(vkey, parsed.publicSignals, parsed.proof);
}
