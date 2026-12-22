// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { statementProfiles, verifyStatement } from "../../src/foundation.js";
import { verify as verify020 } from "../../experimental/mini-0.2.0/src/verifier/verify.js";
import { validEnvelope } from "../helpers.js";

test("mini 0.1.0 proves only a commitment preimage and can be replayed", async () => {
  const profile = statementProfiles().find((item) => item.id === "mini-0.1.0");
  assert.equal(profile.bindsSubject, false);
  assert.equal(profile.bindsContext, false);
  assert.equal(profile.replayResistant, false);
  assert.match(profile.proves, /does not authenticate a subject/);

  const { envelope } = await validEnvelope();
  assert.equal(await verifyStatement(envelope), true);
  assert.equal(await verifyStatement(envelope), true);
  assert.equal(await verify020(envelope), false);
});

test("a 0.2.0 envelope is not accepted as a 0.1.0 statement", async () => {
  const { envelope } = await validEnvelope();
  const forged = {
    ...envelope,
    version: "aegisproof-mini-0.2.0",
    schema: "aegisproof-mini-public-signals-v2",
    publicSignals: [...envelope.publicSignals, "1", "2", "3", "4"],
  };
  assert.equal(await verifyStatement(forged), false);
  assert.equal(await verify020(forged), false);
});
