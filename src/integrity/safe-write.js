// SPDX-License-Identifier: GPL-3.0-or-later
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function writeFileExclusiveAtomic(filePath, data, mode = 0o600, validateTarget = undefined) {
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.includes("\0")) throw new TypeError("出力パスが不正です");
  const absolute = path.resolve(filePath);
  const parent = path.dirname(absolute);
  const base = path.basename(absolute);
  if (!base || base === "." || base === "..") throw new TypeError("出力ファイル名が不正です");
  const fdRoot = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
  if (!fs.existsSync(fdRoot)) throw new Error("安全な出力に必要な directory-fd filesystem がありません");

  const realParent = fs.realpathSync.native(parent);
  const dirFd = fs.openSync(realParent, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
  let tempName;
  let tempFd;
  try {
    const pinnedParent = fs.realpathSync.native(path.join(fdRoot, String(dirFd)));
    if (pinnedParent !== realParent) throw new Error("出力ディレクトリの identity が変化しました");
    const anchored = (name) => path.join(fdRoot, String(dirFd), name);
    if (validateTarget !== undefined) {
      if (typeof validateTarget !== "function") throw new TypeError("validateTarget must be a function");
      validateTarget(path.join(pinnedParent, base));
    }
    tempName = `.aegis-${randomBytes(16).toString("hex")}.tmp`;
    tempFd = fs.openSync(anchored(tempName), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), mode);
    fs.writeFileSync(tempFd, data);
    fs.fsyncSync(tempFd);
    fs.closeSync(tempFd);
    tempFd = undefined;
    fs.linkSync(anchored(tempName), anchored(base));
    fs.unlinkSync(anchored(tempName));
    try { fs.fsyncSync(dirFd); } catch { /* directory fsync is filesystem-dependent */ }
  } finally {
    if (tempFd !== undefined) fs.closeSync(tempFd);
    if (tempName) {
      try { fs.unlinkSync(path.join(fdRoot, String(dirFd), tempName)); } catch { /* already removed */ }
    }
    fs.closeSync(dirFd);
  }
}
