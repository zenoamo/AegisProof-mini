// SPDX-License-Identifier: GPL-3.0-or-later
import { ProofError } from "./errors.js";

const DEFAULTS = {
  proveConcurrency: 1,
  verifyConcurrency: 2,
  maxQueue: 32,
  timeoutMs: 120000,
};

const runtime = {
  closed: false,
  proveConcurrency: DEFAULTS.proveConcurrency,
  verifyConcurrency: DEFAULTS.verifyConcurrency,
  maxQueue: DEFAULTS.maxQueue,
  timeoutMs: DEFAULTS.timeoutMs,
  proveActive: 0,
  verifyActive: 0,
  proveQueue: [],
  verifyQueue: [],
};

function asPositiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function configureSnarkRuntime(options = {}) {
  if (runtime.closed) {
    throw new ProofError("snark runtime は停止済みです", "SHUTDOWN");
  }
  runtime.proveConcurrency = asPositiveInt(options.proveConcurrency, runtime.proveConcurrency);
  runtime.verifyConcurrency = asPositiveInt(options.verifyConcurrency, runtime.verifyConcurrency);
  runtime.maxQueue = asPositiveInt(options.maxQueue, runtime.maxQueue);
  runtime.timeoutMs = asPositiveInt(options.timeoutMs, runtime.timeoutMs);
}

function withTimeout(task, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new ProofError("snark 処理がタイムアウトしました", "TIMEOUT"));
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(task), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

function pump(kind) {
  const activeKey = kind === "prove" ? "proveActive" : "verifyActive";
  const queueKey = kind === "prove" ? "proveQueue" : "verifyQueue";
  const limit = kind === "prove" ? runtime.proveConcurrency : runtime.verifyConcurrency;
  while (runtime[activeKey] < limit && runtime[queueKey].length > 0) {
    const job = runtime[queueKey].shift();
    runtime[activeKey] += 1;
    withTimeout(job.task, runtime.timeoutMs).then(job.resolve, job.reject).finally(() => {
      runtime[activeKey] -= 1;
      pump(kind);
    });
  }
}

function enqueue(kind, task) {
  if (runtime.closed) {
    return Promise.reject(new ProofError("snark runtime は停止済みです", "SHUTDOWN"));
  }
  const queue = kind === "prove" ? runtime.proveQueue : runtime.verifyQueue;
  if (queue.length >= runtime.maxQueue) {
    return Promise.reject(new ProofError("snark キューが上限に達しました", "QUEUE_FULL"));
  }
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump(kind);
  });
}

export function enqueueProve(task) {
  return enqueue("prove", task);
}

export function enqueueVerify(task) {
  return enqueue("verify", task);
}

// Compatibility path for FrozenCore. Verification work uses the verify queue.
export function enqueueSnark(task) {
  return enqueueVerify(task);
}

export async function shutdownSnarkRuntime() {
  runtime.closed = true;
  const pending = [...runtime.proveQueue, ...runtime.verifyQueue];
  runtime.proveQueue = [];
  runtime.verifyQueue = [];
  for (const job of pending) {
    job.reject(new ProofError("snark runtime は停止済みです", "SHUTDOWN"));
  }
  const started = Date.now();
  while ((runtime.proveActive > 0 || runtime.verifyActive > 0) && Date.now() - started < runtime.timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  try {
    const snarkjs = await import("snarkjs");
    if (snarkjs.curves && typeof snarkjs.curves.getCurveFromName === "function") {
      const curve = await snarkjs.curves.getCurveFromName("bn128");
      await curve.terminate();
    }
  } catch {
    // Shutdown still completes if the curve was never loaded.
  }
}

export function resetSnarkRuntimeForTests() {
  runtime.closed = false;
  runtime.proveActive = 0;
  runtime.verifyActive = 0;
  runtime.proveQueue = [];
  runtime.verifyQueue = [];
  runtime.proveConcurrency = DEFAULTS.proveConcurrency;
  runtime.verifyConcurrency = DEFAULTS.verifyConcurrency;
  runtime.maxQueue = DEFAULTS.maxQueue;
  runtime.timeoutMs = DEFAULTS.timeoutMs;
}
