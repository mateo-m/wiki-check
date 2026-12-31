import { expect, test } from "bun:test";

import type { Project } from "../src/config.js";
import { type Ask, type Problem, evaluatePage } from "../src/judge.js";
import { readPage } from "../src/markdown.js";

const page = readPage("Home", "The hand turns once in 60 seconds.\n\n| `length` | 80 | The size. |\n\nIt stops at noon.\n");

const project: Project = {
  ...{ root: ".", wikiFolder: ".", repository: "someone/clock", packageName: "clock" },
  config: { pages: { Home: [] }, code: [], surface: [] },
  pages: [page],
  files: [],
};

const plants = [
  { find: "60 seconds", replace: "90 seconds", reason: "Hand.qml" },
  { find: "| 80 |", replace: "| 40 |", reason: "Hand.qml" },
];

/** A model that gives these problems for the page, and those for the copy with the mistakes. */
const createModel =
  (clean: readonly Problem[], copy: readonly Problem[]): Ask =>
  async (_instructions, input, schema) => {
    if (JSON.stringify(schema).includes("plants")) return { plants };

    return { problems: input.includes("90 seconds") ? copy : clean };
  };

const quote = (text: string) => ({ quote: text, reason: "" });

test("a page passes when the model finds every planted mistake and nothing else", async () => {
  const model = createModel([], [quote("The hand turns once in 90 seconds."), quote("| length | 40 | The size. |")]);

  expect(await evaluatePage(project, page, model)).toEqual({ problems: [], missed: [], planted: 2 });
});

test("a wrong statement is a problem", async () => {
  const problems = [quote("It stops at noon.")];

  expect((await evaluatePage(project, page, createModel(problems, []))).problems).toEqual(problems);
});

test("a model that sees nothing does not pass", async () => {
  expect((await evaluatePage(project, page, createModel([], []))).missed).toEqual(plants);
});

test("a problem in another line does not count as a planted mistake", async () => {
  const model = createModel([], [quote("It stops at noon."), quote("once in 90 seconds")]);

  expect((await evaluatePage(project, page, model)).missed).toEqual(plants.slice(1));
});

test("a model that plants no mistake gets another try, and then fails the page", async () => {
  const model = createModel([], [quote("The hand turns once in 90 seconds."), quote("| length | 40 | The size. |")]);
  let asked = 0;

  const createShyModel =
    (emptyAnswers: number): Ask =>
    async (instructions, input, schema) =>
      JSON.stringify(schema).includes("plants") && ++asked <= emptyAnswers ? { plants: [] } : model(instructions, input, schema);

  expect((await evaluatePage(project, page, createShyModel(1))).planted).toBe(2);
  expect(evaluatePage(project, page, createShyModel(Infinity))).rejects.toThrow("planted no mistake");
});
