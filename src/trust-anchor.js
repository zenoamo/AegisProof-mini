// SPDX-License-Identifier: GPL-3.0-or-later
import path from "node:path";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import {
  BASELINE_REL,
  ML_DSA_ALGORITHM,
  ML_DSA_CONTEXT,
  PROJECT_ROOT,
} from "./constants.js";
import { fromHex, verifyDigest } from "./authenticity/mldsa.js";
import { checkIntegrity } from "./integrity/check.js";
import { trustAnchorDigest } from "./integrity/hash.js";
import { readRegularFile } from "./integrity/safe-read.js";
import { productionRequested } from "./mode.js";

function loadBaselineBytes(root) {
  const opened = readRegularFile(path.join(root, BASELINE_REL));
  if (opened.status !== "ok") return null;
  return opened.bytes;
}

export function trustAnchorHolds(integrity, baselineBytes, trust) {
  if (!integrity || !baselineBytes || !trust || typeof trust !== "object" || Array.isArray(trust)) {
    return false;
  }
  try {
    const publicKeyFile = trust.publicKey;
    const signatureFile = trust.signature;
    if (!publicKeyFile || !signatureFile) return false;
    if (publicKeyFile.algorithm !== ML_DSA_ALGORITHM || signatureFile.algorithm !== ML_DSA_ALGORITHM) return false;
    if (publicKeyFile.context !== ML_DSA_CONTEXT || signatureFile.context !== ML_DSA_CONTEXT) return false;
    const digest = trustAnchorDigest(integrity.manifestBytes, baselineBytes);
    if (signatureFile.digest !== Buffer.from(digest).toString("hex")) return false;
    const publicKey = fromHex(publicKeyFile.publicKey, ml_dsa87.lengths.publicKey);
    const signature = fromHex(signatureFile.signature, ml_dsa87.lengths.signature);
    return verifyDigest(publicKey, signature, digest) === true;
  } catch {
    return false;
  }
}

export async function assertProductionTrust(root = PROJECT_ROOT, trust) {
  const integrity = await checkIntegrity(root);
  const baselineBytes = loadBaselineBytes(root);
  if (!baselineBytes) return false;
  return trustAnchorHolds(integrity, baselineBytes, trust) === true;
}

export async function enforceTrustIfProduction(root, options = {}) {
  if (!productionRequested(options)) return true;
  return assertProductionTrust(root, options.trust);
}
