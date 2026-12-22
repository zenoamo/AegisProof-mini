// SPDX-License-Identifier: GPL-3.0-or-later
import * as snarkjs from "snarkjs";
import { PROJECT_ROOT, SCHEMA, VERSION } from "../constants.js";
import { isCanonicalFieldString } from "../field.js";
import { checkIntegrity } from "../integrity/check.js";
import { hasForbiddenKey, parseJsonStrict } from "../json.js";
import { enqueueVerify } from "../snark-runtime.js";
import { enforceTrustIfProduction } from "../trust-anchor.js";

function isFieldCoord(value) {
  return isCanonicalFieldString(value);
}

function isG1(values) {
  return Array.isArray(values) && values.length === 3 && values.every(isFieldCoord);
}

function isG2(values) {
  return (
    Array.isArray(values) &&
    values.length === 3 &&
    values.every((row) => Array.isArray(row) && row.length === 2 && row.every(isFieldCoord))
  );
}

function isMiniVerificationKey(vkey) {
  return Boolean(
    vkey &&
      vkey.protocol === "groth16" &&
      vkey.curve === "bn128" &&
      vkey.nPublic === 1 &&
      Array.isArray(vkey.vk_alpha_1) &&
      Array.isArray(vkey.vk_beta_2) &&
      Array.isArray(vkey.vk_gamma_2) &&
      Array.isArray(vkey.vk_delta_2) &&
      Array.isArray(vkey.IC) &&
      vkey.IC.length === 2,
  );
}

function isGroth16Proof(proof) {
  return Boolean(
    proof &&
      proof.protocol === "groth16" &&
      proof.curve === "bn128" &&
      isG1(proof.pi_a) &&
      isG2(proof.pi_b) &&
      isG1(proof.pi_c),
  );
}

function isMiniPublicSignals(publicSignals) {
  return Boolean(
    Array.isArray(publicSignals) &&
      publicSignals.length === 1 &&
      isCanonicalFieldString(publicSignals[0]),
  );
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
    pi_a: proof.pi_a.slice(),
    pi_b: proof.pi_b.map((row) => row.slice()),
    pi_c: proof.pi_c.slice(),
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

export async function verify(envelope, root = PROJECT_ROOT, options = {}) {
  const parsed = readEnvelope(envelope);
  if (!parsed) return false;
  if (await enforceTrustIfProduction(root, options) !== true) return false;
  const integrity = await checkIntegrity(root);
  let vkey;
  try {
    vkey = parseJsonStrict(integrity.artifactBytes["verification_key.json"].toString("utf8"));
  } catch {
    return false;
  }
  return verifyGroth16(vkey, parsed.publicSignals, parsed.proof);
}
