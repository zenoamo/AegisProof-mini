// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";

import {
  InputError,
  isCanonicalFieldString,
  parseFieldElement,
} from "../src/index.js";
import { BN254_SCALAR_FIELD } from "../src/constants.js";

test("field parser accepts canonical decimal strings", () => {
  assert.equal(parseFieldElement("0"), 0n);
  assert.equal(parseFieldElement("42", "secret"), 42n);
  assert.equal(isCanonicalFieldString("42"), true);
});

test("field parser rejects non-canonical and out-of-range values", () => {
  for (const value of ["", "01", "-1", "1.0", " 1", 1, null]) {
    assert.throws(() => parseFieldElement(value), InputError);
    assert.equal(isCanonicalFieldString(value), false);
  }
  const outOfRange = BN254_SCALAR_FIELD.toString();
  assert.throws(() => parseFieldElement(outOfRange), InputError);
  assert.equal(isCanonicalFieldString(outOfRange), false);
});

test("errors preserve their cause", () => {
  const cause = new Error("root");
  const error = new InputError("wrapped", { cause });
  assert.equal(error.cause, cause);
  assert.equal(error.code, "INPUT");
});
