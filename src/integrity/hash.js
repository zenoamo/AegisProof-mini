// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from "node:crypto";
import fs from "node:fs";

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function canonicalArtifactPayload(artifacts) {
  const keys = Object.keys(artifacts).sort();
  const ordered = {};
  for (const key of keys) {
    ordered[key] = artifacts[key];
  }
  return JSON.stringify(ordered);
}

export function artifactDigest(artifacts) {
  return createHash("sha256").update(canonicalArtifactPayload(artifacts), "utf8").digest();
}

export function manifestDigest(manifestBytes) {
  if (!Buffer.isBuffer(manifestBytes) && !(manifestBytes instanceof Uint8Array)) {
    throw new TypeError("manifest バイト列が不正です");
  }
  return createHash("sha256").update(manifestBytes).digest();
}

function requireBytes(value, label) {
  if (!Buffer.isBuffer(value) && !(value instanceof Uint8Array)) {
    throw new TypeError(`${label} バイト列が不正です`);
  }
  return Buffer.from(value);
}

function u32be(length) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(length);
  return out;
}

// Domain-separated digest over manifest.json and baseline.json bytes.
// Length prefixes keep the two files from being ambiguous concatenations.
export function trustAnchorDigest(manifestBytes, baselineBytes) {
  const manifest = requireBytes(manifestBytes, "manifest");
  const baseline = requireBytes(baselineBytes, "baseline");
  return createHash("sha256")
    .update("aegisproof-mini/trust-anchor/v1\n", "utf8")
    .update(u32be(manifest.length))
    .update(manifest)
    .update(u32be(baseline.length))
    .update(baseline)
    .digest();
}
