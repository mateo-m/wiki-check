import { once } from "node:events";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

import { type CodeResult, type Result, type Share, evaluateCode, evaluatePages } from "./evaluate.js";
import type { Loaded } from "./load.js";
import { tieSections } from "./ties.js";

type Evaluated = { readonly code: CodeResult; readonly pages: Result };
/** No thread can get `ties`, because it has a function. */
type Task = { readonly snapshot: Omit<Loaded, "ties">; readonly share: Share };

/** Each thread has its own copy of the project, so more of them than this only take memory. */
const MOST_THREADS = 8;

const add = (results: readonly Result[]): Result => ({
  made: results.reduce((sum, { made }) => sum + made, 0),
  unnoticed: results.flatMap(({ unnoticed }) => unnoticed),
  untried: [...new Set(results.flatMap(({ untried = [] }) => untried))],
});

const sum = (numbers: readonly number[]) => numbers.reduce((total, number) => total + number, 0);

const runThreads = async (snapshot: Task["snapshot"]) => {
  const count = Math.min(availableParallelism(), MOST_THREADS);
  const workers: Worker[] = [];

  try {
    for (let index = 0; index < count; index++) workers.push(new Worker(new URL(import.meta.url), { workerData: { snapshot, share: { index, count } } satisfies Task }));

    return await Promise.all(workers.map(async (worker) => ((await once(worker, "message")) as [Evaluated])[0]));
  } finally {
    // After a failure of one thread, the others would work on for minutes.
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
};

/** Each change is a question of its own, so every core of the computer takes some of them. */
export const evaluateInThreads = async ({ project, code, api }: Loaded): Promise<Evaluated> => {
  const parts = await runThreads({ project, code, api });
  const codes = parts.map((part) => part.code);

  return {
    code: {
      code: add(codes.map(({ code }) => code)),
      settings: add(codes.map(({ settings }) => settings)),
      whole: add(codes.map(({ whole }) => whole)),
      counts: codes.flatMap(({ counts }) => counts),
      broken: sum(codes.map(({ broken }) => broken)),
      ignored: sum(codes.map(({ ignored }) => ignored)),
      isEmpty: codes.every(({ isEmpty }) => isEmpty),
    },
    pages: add(parts.map(({ pages }) => pages)),
  };
};

if (!isMainThread) {
  const { snapshot, share } = workerData as Task;
  const loaded = { ...snapshot, ties: tieSections(snapshot.project, snapshot.code, snapshot.api) };

  parentPort?.postMessage({ code: evaluateCode(loaded, share), pages: evaluatePages(loaded, share) } satisfies Evaluated);
}
