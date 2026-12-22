// SPDX-License-Identifier: GPL-3.0-or-later
import { PROJECT_ROOT } from "./constants.js";
import { verify } from "./verifier/verify.js";
import { assertProductionTrust } from "./trust-anchor.js";

// Groth16 verification plus a fail-closed ML-DSA check over manifest and baseline bytes.
export async function verifyAuthenticated(envelope, authenticity, root = PROJECT_ROOT) {
  if (await assertProductionTrust(root, authenticity) !== true) return false;
  return verify(envelope, root, { mode: "production", trust: authenticity });
}
