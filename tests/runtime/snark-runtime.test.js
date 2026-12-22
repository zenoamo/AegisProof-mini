// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  configureSnarkRuntime,
  enqueueProve,
  enqueueVerify,
  resetSnarkRuntimeForTests,
  shutdownSnarkRuntime,
} from "../../src/snark-runtime.js";
import { verify } from "../../src/verifier/verify.js";
import { validEnvelope } from "../helpers.js";

describe("snark runtime", { concurrency: false }, () => {
  test("prove and verify queues run independently and shutdown rejects new work", async () => {
    resetSnarkRuntimeForTests();
    configureSnarkRuntime({ proveConcurrency: 1, verifyConcurrency: 2, maxQueue: 8, timeoutMs: 30000 });
    const { envelope } = await validEnvelope();

    const started = Date.now();
    const results = await Promise.all([
      verify(envelope),
      verify(envelope),
      verify(envelope),
      verify(envelope),
    ]);
    const elapsed = Date.now() - started;
    assert.deepEqual(results, [true, true, true, true]);
    assert.equal(elapsed > 0, true);

    let proveStarted = false;
    const proveJob = enqueueProve(async () => {
      proveStarted = true;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return "prove";
    });
    const verifyJob = enqueueVerify(async () => "verify");
    assert.equal(await verifyJob, "verify");
    assert.equal(await proveJob, "prove");
    assert.equal(proveStarted, true);

    await shutdownSnarkRuntime();
    await assert.rejects(() => enqueueVerify(async () => true), /停止済み/);
    resetSnarkRuntimeForTests();
    assert.equal(await verify(envelope), true);
  });

  test("a timed-out task keeps its execution slot until the underlying work settles", async () => {
    resetSnarkRuntimeForTests();
    configureSnarkRuntime({ verifyConcurrency: 1, maxQueue: 4, timeoutMs: 20 });
    let release;
    let secondStarted = false;
    const first = enqueueVerify(() => new Promise((resolve) => { release = resolve; }));
    const second = enqueueVerify(async () => { secondStarted = true; return "second"; });
    await assert.rejects(() => first, /タイムアウト/);
    assert.equal(secondStarted, false);
    release("first-finished");
    assert.equal(await second, "second");
    assert.equal(secondStarted, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    resetSnarkRuntimeForTests();
  });

  test("a full queue and a timeout reject without leaking TypeError", async () => {
    resetSnarkRuntimeForTests();
    configureSnarkRuntime({ proveConcurrency: 1, verifyConcurrency: 1, maxQueue: 1, timeoutMs: 30 });
    const active = enqueueVerify(() => new Promise((resolve) => setTimeout(resolve, 80)));
    const queued = enqueueVerify(() => new Promise((resolve) => setTimeout(resolve, 80)));
    await assert.rejects(() => enqueueVerify(async () => true), /上限/);
    await assert.rejects(() => active, /タイムアウト/);
    await assert.rejects(() => queued, /タイムアウト/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    resetSnarkRuntimeForTests();
  });
});
