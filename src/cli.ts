#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { checkLock, compareProject, readEntries } from "./compare.js";
import { LOCK_FILE, type Project, hashPage, isLayout, readLock, readProject, runGit } from "./config.js";
import { checkExamples } from "./examples.js";
import { createClaude, evaluatePage } from "./judge.js";
import type { Page } from "./markdown.js";
import { evaluateChecks } from "./plant.js";
import type { Entry } from "./surface.js";

const USAGE = `Usage: wiki-check code|check|eval [--wiki <folder>] [--model <name>] [--all]

code    Compares the README and the wiki with the code, and tries the examples.
check   Does the same, and checks that the eval passed for this code and this wiki.
eval    Does what code does, makes mistakes on purpose to test the checks, and writes ${LOCK_FILE}.

--wiki   The clone of the wiki. The default is .wiki.
--model  Also lets this model of Claude read the pages, such as opus. Without it, no model is used.
--all    Lets the model read every page, also the ones that did not change.`;

const AT_ONCE = 3;

const fail = (problems: readonly string[]) => {
  if (problems.length === 0) return false;
  console.error(problems.map((problem) => `- ${problem}`).join("\n"));
  process.exitCode = 1;

  return true;
};

/** Makes mistakes on purpose, and tells whether the checks reported all of them. */
const testChecks = async (project: Project, entries: readonly Entry[]) => {
  for (const [name, { planted, missed }] of Object.entries(await evaluateChecks(project, entries))) {
    console.info(`${name}: ${planted - missed.length} of ${planted} found`);
    fail(missed.map((place) => `No check notices a mistake here: ${place}`));
  }
};

/** Lets a model read the pages that changed since it read them, and returns the ones that passed. */
const askModel = async (project: Project, model: string, isComplete: boolean) => {
  const { readByModel = {} } = readLock(project.root);
  const passed: Record<string, string> = {};
  const queue: Page[] = [];
  const ask = createClaude(model);

  for (const page of project.pages.filter(({ name }) => !isLayout(name))) {
    const hash = hashPage(project, page);

    if (!isComplete && readByModel[page.name] === hash) passed[page.name] = hash;
    else queue.push(page);
  }

  const evaluateNext = async () => {
    for (let page = queue.shift(); page; page = queue.shift()) {
      const { problems, missed, planted } = await evaluatePage(project, page, ask);

      console.info(`${page.name}: ${problems.length} wrong statements, ${planted - missed.length} of ${planted} planted mistakes found`);
      for (const { quote, reason } of problems) fail([`${page.name}: "${quote}" ${reason}`]);
      for (const { replace, reason } of missed) fail([`${page.name}: the model did not see the planted mistake "${replace}" (${reason})`]);
      if (problems.length === 0 && missed.length === 0) passed[page.name] = hashPage(project, page);
    }
  };

  await Promise.all(Array.from({ length: AT_ONCE }, evaluateNext));

  return passed;
};

const sortKeys = (hashes: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b, "en")));

const evaluate = async (project: Project, entries: readonly Entry[], model: string | undefined, isComplete: boolean) => {
  const { root, wikiFolder } = project;

  if (runGit(wikiFolder, "status", "--porcelain")) throw new Error("Commit the wiki first, because the lock names its commit");

  await testChecks(project, entries);
  if (process.exitCode) return;

  const lock = readLock(root);
  const pages = Object.fromEntries(project.pages.filter(({ name }) => !isLayout(name)).map((page) => [page.name, hashPage(project, page)]));
  const stale = Object.keys(pages).filter((name) => lock.pages[name] && lock.pages[name] !== pages[name]);
  // A page that nobody changed since a model read it stays read.
  const read = model ? await askModel(project, model, isComplete) : Object.fromEntries(Object.entries(lock.readByModel ?? {}).filter(([name, hash]) => pages[name] === hash));

  if (!model && stale.length > 0) console.info(`These pages or their code changed. No program understands their sentences, so read them again: ${stale.join(", ")}`);

  const passed = model ? read : pages;

  writeFileSync(
    join(root, LOCK_FILE),
    `${JSON.stringify({ wiki: runGit(wikiFolder, "rev-parse", "HEAD"), pages: sortKeys(passed), ...(Object.keys(read).length > 0 ? { readByModel: sortKeys(read) } : {}) }, null, 2)}\n`,
  );
};

const run = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { wiki: { type: "string", default: ".wiki" }, model: { type: "string" }, all: { type: "boolean", default: false } },
  });
  const [command, ...rest] = positionals;

  if (rest.length > 0 || !command || !["code", "check", "eval"].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;

    return;
  }

  const root = process.cwd();
  const project = readProject(root, resolve(root, values.wiki));
  const entries = readEntries(project);
  const problems = [...compareProject(project, entries), ...(await checkExamples(project)), ...(command === "check" ? checkLock(project) : [])];

  if (fail(problems)) return;
  if (command === "eval") await evaluate(project, entries, values.model, values.all);
  if (!process.exitCode) console.info("The documentation is up to date with the code.");
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
