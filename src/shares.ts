import { once } from "node:events";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

import { type CodeResult, type Result, type Share, evaluateCode, evaluatePages } from "./evaluate.js";
import { load } from "./load.js";

type Evaluated = { readonly code: CodeResult; readonly pages: Result };
type Task = { readonly root: string; readonly wikiFolder: string; readonly share: Share };

/** Each thread reads the whole project again, so more of them than this only take memory. */
const MOST_THREADS = 8;

const add = (results: readonly Result[]): Result => ({
  made: results.reduce((sum, { made }) => sum + made, 0),
  unnoticed: results.flatMap(({ unnoticed }) => unnoticed),
  untried: [...new Set(results.flatMap(({ untried = [] }) => untried))],
});

const sum = (numbers: readonly number[]) => numbers.reduce((total, number) => total + number, 0);

/** Each change is a question of its own, so every core of the computer takes some of them. */
export const evaluateInThreads = async (root: string, wikiFolder: string): Promise<Evaluated> => {
  const count = Math.min(availableParallelism(), MOST_THREADS);
  const parts = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { root, wikiFolder, share: { index, count } } satisfies Task });
      const [part] = (await once(worker, "message")) as [Evaluated];

      return part;
    }),
  );
  const codes = parts.map(({ code }) => code);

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
  const { root, wikiFolder, share } = workerData as Task;
  const loaded = load(root, wikiFolder);

  parentPort?.postMessage({ code: evaluateCode(loaded, share), pages: evaluatePages(loaded, share) } satisfies Evaluated);
}
