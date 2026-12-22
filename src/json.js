// SPDX-License-Identifier: GPL-3.0-or-later

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function parseJsonStrict(text) {
  return JSON.parse(text, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new SyntaxError("JSON に禁止されたキーがあります");
    }
    return value;
  });
}

export function hasForbiddenKey(value) {
  if (!value || typeof value !== "object") return false;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey(value[key])) return true;
  }
  return false;
}
