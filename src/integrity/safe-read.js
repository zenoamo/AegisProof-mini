// SPDX-License-Identifier: GPL-3.0-or-later
import fs from "node:fs";

function sameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.ino !== 0;
}

export function readRegularFile(filePath, maxBytes) {
  let fd;
  try {
    // Open first, refusing a symlink at the final path component. All checks
    // and reads below operate on this descriptor, not on a re-resolved path.
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(filePath, flags);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.size <= 0 || (maxBytes !== undefined && opened.size > maxBytes)) {
      return { status: "invalid-size" };
    }
    const bytes = Buffer.alloc(opened.size);
    const read = fs.readSync(fd, bytes, 0, opened.size, 0);
    if (read !== opened.size) return { status: "invalid-size" };
    const after = fs.fstatSync(fd);
    if (
      opened.size !== after.size ||
      opened.mtimeMs !== after.mtimeMs ||
      (opened.ino !== 0 && !sameFileIdentity(opened, after))
    ) {
      return { status: "rejected" };
    }
    return { status: "ok", bytes };
  } catch (err) {
    if (err && err.code === "ENOENT") return { status: "missing" };
    if (err && (err.code === "ELOOP" || err.code === "EINVAL")) return { status: "rejected" };
    throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
