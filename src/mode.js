// SPDX-License-Identifier: GPL-3.0-or-later

export function resolveMode(options = {}) {
  if (options && (options.mode === "production" || options.mode === "development")) {
    return options.mode;
  }
  if (process.env.AEGISPROOF_MODE === "production") return "production";
  return "development";
}

export function productionRequested(options = {}) {
  return resolveMode(options) === "production";
}
