#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { checkLock, compareProject } from "./compare.js";
import { LOCK_FILE, type Project, hashPage, isLayout, readLock, readProject, runGit } from "./config.js";
import { checkExamples } from "./examples.js";
import { createClaude, evaluatePage } from "./judge.js";
import type { Page } from "./markdown.js";

const USAGE = `Usage: wiki-check code|check|eval [--wiki <folder>] [--model <name>] [--all]

code    Compares the README and the wiki with the code, and tries the examples.
check   Does the same, and checks that the eval passed for this code and this wiki.
eval    Asks a model which statements are wrong, and writes ${LOCK_FILE} when there are none.

--wiki   The clone of the wiki. The default is .wiki.
--model  The model of the eval. The default is opus.
--all    Evaluates every page, also the ones that did not change.`;

const AT_ONCE = 3;

const fail = (problems: readonly string[]) => {
  if (problems.length === 0) return false;
  console.error(problems.map((problem) => `- ${problem}`).join("\n"));
  process.exitCode = 1;

  return true;
};

const evaluate = async (project: Project, model: string, isComplete: boolean) => {
  const { root, wikiFolder } = project;

  if (runGit(wikiFolder, "status", "--porcelain")) throw new Error("Commit the wiki first, because the lock names its commit");

  const lock = readLock(root);
  const pages = project.pages.filter(({ name }) => !isLayout(name));
  const passed: Record<string, string> = {};
  const queue: Page[] = [];
  const ask = createClaude(model);

  for (const page of pages) {
    const hash = hashPage(project, page);

    if (!isComplete && lock.pages[page.name] === hash) passed[page.name] = hash;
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

  const names = pages.map(({ name }) => name).filter((name) => passed[name]);

  writeFileSync(
    join(root, LOCK_FILE),
    `${JSON.stringify({ wiki: runGit(wikiFolder, "rev-parse", "HEAD"), pages: Object.fromEntries(names.sort().map((name) => [name, passed[name]])) }, null, 2)}\n`,
  );
};

const run = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { wiki: { type: "string", default: ".wiki" }, model: { type: "string", default: "opus" }, all: { type: "boolean", default: false } },
  });
  const [command, ...rest] = positionals;

  if (rest.length > 0 || !command || !["code", "check", "eval"].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;

    return;
  }

  const root = process.cwd();
  const project = readProject(root, resolve(root, values.wiki));
  const problems = [...compareProject(project), ...(await checkExamples(project)), ...(command === "check" ? checkLock(project) : [])];

  if (fail(problems)) return;
  if (command === "eval") await evaluate(project, values.model, values.all);
  if (!process.exitCode) console.info("The documentation is up to date with the code.");
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
