// SPDX-License-Identifier: GPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { ARTIFACTS, BN254_SCALAR_FIELD, PROJECT_ROOT, PUBLIC_SIGNALS, SCHEMA, VERSION } from "./constants.js";
import { poseidonCommitment, poseidonHash } from "./commitment.js";
import { isCanonicalFieldString } from "./field.js";
import { verify as verifyMini } from "./verifier/verify.js";
import {
  ARTIFACTS as FROZEN_ARTIFACTS,
  DOMAINS,
  PUBLIC_SIGNALS as FROZEN_SIGNALS,
  SCHEMA as FROZEN_SCHEMA,
  VERSION as FROZEN_VERSION,
} from "../frozencore/src/constants.js";
import { verify as verifyFrozen } from "../frozencore/src/verify.js";
import { verifyGuest } from "../frozencore/src/guest-verify.js";
import { guestPublicMatch } from "../frozencore/src/review.js";
import { GENERATION_DESCRIPTORS } from "./generations/descriptors.js";

export const RETIRED_MINI_SCHEMA = "aegisproof-mini-public-signals-v1";
export const RETIRED_MINI_VERSION = "aegisproof-mini-0.1.0";
export const MINI_010_LOCAL_ACCEPTANCE = "canonical";
export const MINI_020_ROOT = "experimental/mini-0.2.0";

// Profiles describe statements this repository can name.
// verifiableHere means the working tree has the matching circuit and key.
export function statementProfiles() {
  return GENERATION_DESCRIPTORS.map((descriptor) => ({
    ...descriptor,
    publicSignals: [...descriptor.publicSignals],
  }));
}

export function identifyStatement(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { id: null, verifiable: false, reason: "not-an-envelope" };
  }
  const count = Array.isArray(envelope.publicSignals) ? envelope.publicSignals.length : null;
  if (
    envelope.schema === "aegisproof-mini-public-signals-v2" &&
    envelope.version === "aegisproof-mini-0.2.0" &&
    count === 5
  ) {
    return { id: "mini-0.2.0", verifiable: false, reason: "experimental-tree" };
  }
  if (
    envelope.schema === FROZEN_SCHEMA &&
    envelope.version === FROZEN_VERSION &&
    envelope.production === false &&
    count === FROZEN_SIGNALS.length
  ) {
    return { id: "frozencore-statement-0.1.0", verifiable: true };
  }
  if (envelope.schema === SCHEMA && envelope.version === VERSION && count === PUBLIC_SIGNALS.length) {
    return { id: "mini-0.1.0", verifiable: true };
  }
  if (envelope.schema === RETIRED_MINI_SCHEMA || envelope.version === RETIRED_MINI_VERSION) {
    return { id: "mini-0.1.0", verifiable: false, reason: "signal-count-does-not-match-0.1.0" };
  }
  if (count === FROZEN_SIGNALS.length) {
    return { id: null, verifiable: false, reason: "signal-count-is-not-a-schema" };
  }
  return { id: null, verifiable: false, reason: "unknown-statement" };
}

function namedFrozenSignals(envelope) {
  if (!envelope || !Array.isArray(envelope.publicSignals) || envelope.publicSignals.length !== FROZEN_SIGNALS.length) {
    return null;
  }
  return Object.fromEntries(FROZEN_SIGNALS.map((name, index) => [name, envelope.publicSignals[index]]));
}

export function frozenReuseIdentity(envelope) {
  const named = namedFrozenSignals(envelope);
  if (!named) return null;
  const parts = [
    named.subjectCommitment,
    named.contextHash,
    named.policyId,
    named.policyVersion,
    named.epoch,
    named.domainSeparator,
  ];
  if (parts.some((value) => !isCanonicalFieldString(value))) return null;
  return parts.join(":");
}

export async function verifyFrozenBound(statement, options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) return false;
  if (!options.guestEnvelope) return false;
  if (!isCanonicalFieldString(options.trustedRevocationRoot) || !isCanonicalFieldString(options.trustedStateRoot)) {
    return false;
  }
  const statementOk = await verifyFrozen(statement);
  if (statementOk !== true) return false;
  const guestOk = await verifyGuest(options.guestEnvelope);
  if (guestOk !== true) return false;
  if (guestPublicMatch(options.guestEnvelope, statement) !== true) return false;
  const named = namedFrozenSignals(statement);
  if (!named) return false;
  if (named.revocationRoot !== options.trustedRevocationRoot) return false;
  if (named.stateRoot !== options.trustedStateRoot) return false;
  return true;
}

// Selects the verifier whose schema and key match the envelope.
// A proof from one statement is never checked with the other statement's key.
// FrozenCore statement verification also requires the guest proof and trusted roots.
export async function verifyStatement(envelope, options = {}) {
  const found = identifyStatement(envelope);
  if (found.id === "mini-0.1.0" && found.verifiable) return verifyMini(envelope, undefined, options);
  if (found.id === "frozencore-statement-0.1.0") return verifyFrozenBound(envelope, options);
  return false;
}

export async function commitmentImages(secret) {
  if (typeof secret !== "bigint" || secret < 0n || secret >= BN254_SCALAR_FIELD) {
    throw new TypeError("secret はスカラーフィールドの範囲内の bigint である必要があります");
  }
  const mini = await poseidonCommitment(secret);
  const frozencore = await poseidonHash([DOMAINS.COMMITMENT, secret]);
  return { mini, frozencore, equal: mini === frozencore };
}

export function verificationKeyBinding() {
  const miniVk = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, ARTIFACTS["verification_key.json"]), "utf8"));
  const mini020Path = `${MINI_020_ROOT}/keys/verification_key.json`;
  const mini020Vk = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, mini020Path), "utf8"));
  const frozenVk = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, FROZEN_ARTIFACTS["statement.vk"]), "utf8"));
  return {
    mini: { nPublic: miniVk.nPublic, path: ARTIFACTS["verification_key.json"] },
    mini020: { nPublic: mini020Vk.nPublic, path: mini020Path },
    frozencore: { nPublic: frozenVk.nPublic, path: FROZEN_ARTIFACTS["statement.vk"] },
    sameKey: JSON.stringify(miniVk.IC) === JSON.stringify(frozenVk.IC),
  };
}
