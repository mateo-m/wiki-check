#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { updatePages } from "./compare.js";
import { type Result, evaluateExamples } from "./evaluate.js";
import { checkExamples } from "./examples.js";
import { type Loaded, listPending, listProblems, load } from "./load.js";
import { type Change, LOCK_FILE, acceptChanges, createEntries, hasLock, readLock, writeLock, writeWhole } from "./lock.js";
import { TEMPORARY_FOLDER, findLastCommit, hasCommonStart, runGit } from "./project.js";
import { evaluateInThreads } from "./shares.js";
import type { CodeSymbol } from "./symbols.js";
import type { Ties } from "./ties.js";

const USAGE = `Usage: wiki-check check [--wiki <folder>]
       wiki-check write [--wiki <folder>]
       wiki-check accept [<name> ...] [--wiki <folder>]
       wiki-check map [<name>] [--wiki <folder>]
       wiki-check eval [--wiki <folder>]

check   Compares the pages with the code, runs the examples, and lists the
        sections and files that changed since someone last read them.
write   Writes the names, types, defaults, signatures and usage texts of the
        code into the pages.
accept  Says that you read these sections and files and that the pages are
        right, such as Options#travel, Options for the whole page, or
        src/main.ts. Without a name it accepts everything, and only in a
        project that has no lock yet.
map     Shows which code each section is about and why, or which sections are
        about one name, file or page.
eval    Changes the code, the settings and the pages in memory, one place at
        a time, and fails when nothing notices a change.

--wiki  The clone of the wiki. The default is .wiki.`;

/** More parts of one file than this are shown as a number. */
const MOST_NAMES = 8;

const fail = (problems: readonly string[]) => {
  if (problems.length === 0) return false;
  console.error([...new Set(problems)].map((problem) => `- ${problem}`).join("\n"));
  process.exitCode = 1;

  return true;
};

/** Names each part, or only their number when one file has many of them. */
const describeParts = (parts: readonly CodeSymbol[], describe: (name: string, place: string) => string) =>
  [...Map.groupBy(parts, ({ file }) => file)].flatMap(([file, own]) =>
    own.length > MOST_NAMES ? [describe(`${own.length} parts`, file)] : own.map(({ id, name, line }) => describe(id === file ? "the file" : name, `${file}:${line}`)),
  );

const describeChange = (change: Change, { sections }: Ties) => {
  const { kind, key, state } = change;

  if (kind === "file") {
    if (key === "wiki.json") return `${key} ${state === "changed" ? "has other settings" : `is ${state}`}`;

    const near = [...sections].filter(([, ids]) => [...ids.keys()].some((id) => id === key || id.startsWith(`${key}#`))).map(([name]) => name);
    const what = state === "new" ? "is a new file, and no section is about it" : state === "gone" ? "is gone, and no section was about it" : "has other imports, another order of its parts, or other code between them";

    return `${key} ${what}${near.length > 0 ? ` (sections about it: ${near.join(", ")})` : ""}`;
  }
  if (state !== "changed") return `${key} is ${state}`;

  return [
    key,
    ...(change.hasNewText ? ["its text changed"] : []),
    ...describeParts(change.changed, (name, place) => `${name} changed (${place})`),
    ...describeParts(change.added, (name, place) => `it is now also about ${name} (${place})`),
    ...describeParts(change.dropped, (name, place) => `it is no longer about ${name} (${place})`),
    ...change.removed.map((id) => `${id} is gone`),
  ].join("\n    ");
};

const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

/** Finds everything that is wrong for certain, so no command goes on from a page with a mistake. */
const validate = async (loaded: Loaded) => {
  const { problems, checked, unchecked } = await checkExamples(loaded.project, loaded.api);

  return { isWrong: fail([...listProblems(loaded), ...problems]), checked, unchecked };
};

/** Code that the whole project uses leads to most of the sections, and nobody reads a long list. */
const MOST_FURTHER = 5;

/** The lock names the sections that name the code. Others can tell something about it without a name. */
const showFurther = ({ ties }: Loaded, pending: readonly Change[]) => {
  const waiting = new Set(pending.map(({ key }) => key));
  const keys = ties.listFurther(pending.flatMap((change) => (change.kind === "section" ? change.changed.map(({ id }) => id) : []))).filter((key) => !waiting.has(key));

  const nearest = keys.slice(0, MOST_FURTHER);
  const more = keys.length > nearest.length ? `, and ${keys.length - nearest.length} more` : "";

  if (keys.length > 0) console.error(`\n${count(keys.length, "other section")} about code that uses these parts: ${nearest.join(", ")}${more}\n`);
};

const countPending = (pending: readonly Change[]) => {
  const files = pending.filter(({ kind }) => kind === "file").length;
  const sections = pending.length - files;

  return [...(sections > 0 ? [count(sections, "section")] : []), ...(files > 0 ? [count(files, "file")] : [])].join(" and ");
};

const check = async (loaded: Loaded) => {
  const { project, ties } = loaded;
  const pending = listPending(loaded);

  if (pending.length > 0) {
    const last = findLastCommit(project.root, LOCK_FILE);

    console.error(`${countPending(pending)} to read again. ${last ? `See what changed with \`git diff ${last}\`. ` : ""}Correct each page that is wrong, then run \`wiki-check accept\` with these names.\n`);
    fail(pending.map((change) => describeChange(change, ties)));
    showFurther(loaded, pending);
  }

  const { checked, unchecked } = await validate(loaded);

  if (pending.length === 0 && readLock(project.root).wiki !== runGit(project.wikiFolder, "rev-parse", "HEAD")) fail([`${LOCK_FILE} belongs to another commit of the wiki. Run \`wiki-check accept\`.`]);
  if (process.exitCode) return;
  console.info(`${count(ties.sections.size, "section")} read since their code last changed. ${count(checked, "example")} checked${unchecked.length > 0 ? `, ${unchecked.length} not: ${unchecked.join(", ")}` : ""}.`);
};

const write = ({ project, api }: Loaded) => {
  const { texts } = updatePages(project, api);

  for (const { name, file, parts } of project.pages) {
    const text = texts.get(name);

    if (text === undefined || text === parts.join("")) continue;
    writeWhole(file, text);
    console.info(`Wrote ${name}`);
  }
};

/** Finds the changes that the names mean. A page comes before a file with the same name. */
const findNamed = (pending: readonly Change[], names: readonly string[]) => {
  const unknown: string[] = [];
  const found = names.flatMap((name) => {
    const sections = pending.filter(({ kind, key }) => kind === "section" && (key === name || key.startsWith(`${name}#`)));
    const own = sections.length > 0 ? sections : pending.filter(({ key }) => key === name);

    if (own.length === 0) unknown.push(name);

    return own;
  });

  if (unknown.length > 0) throw new Error(`Nothing to accept in ${unknown.join(", ")}. ${pending.length > 0 ? `These wait: ${pending.map(({ key }) => key).join(", ")}` : "Nothing waits."}`);

  return [...new Set(found)];
};

const accept = async (loaded: Loaded, names: readonly string[]) => {
  const { project, code, ties } = loaded;

  if ((await validate(loaded)).isWrong) return;

  const lock = readLock(project.root);

  // A stopped run can leave a file with this start, and it is no part of the wiki.
  if (runGit(project.wikiFolder, "status", "--porcelain", "--untracked-files=all").split("\n").some((line) => line !== "" && !line.startsWith(`?? ${TEMPORARY_FOLDER}`))) throw new Error(`Commit the wiki first, because ${LOCK_FILE} names its commit`);
  // A clone of another wiki can have the same pages.
  if (/^[\da-f]{40}$/.test(lock.wiki) && !hasCommonStart(project.wikiFolder, lock.wiki)) throw new Error(`${LOCK_FILE} belongs to the commit ${lock.wiki}, and the history of the wiki in ${project.wikiFolder} does not have it. Fetch it, or clone the right wiki.`);

  const pending = listPending(loaded);

  if (names.length === 0 && hasLock(project.root) && pending.length > 0) throw new Error(`Name what you read: ${pending.map(({ key }) => key).join(", ")}`);

  const accepted = names.length === 0 ? pending : findNamed(pending, names);

  writeLock(project.root, { wiki: runGit(project.wikiFolder, "rev-parse", "HEAD"), ...acceptChanges(lock, createEntries(project, code, ties), accepted, pending) });
  console.info(`Accepted ${countPending(accepted) || "the commit of the wiki"}. ${pending.length - accepted.length} left.`);
};

const map = ({ ties }: Loaded, name: string | undefined) => {
  for (const [key, ids] of ties.sections) {
    const symbols = [...ids.keys()].flatMap((id) => ties.symbols.get(id) ?? []);
    const isAsked = name === undefined || key === name || key.startsWith(`${name}#`);
    const shown = isAsked ? symbols : symbols.filter((symbol) => symbol.name === name || symbol.name.endsWith(`.${name}`) || symbol.file === name || symbol.id === name);

    if (shown.length === 0 && !isAsked) continue;

    const files = Map.groupBy(shown, ({ file }) => file);

    console.info(`${key}${shown.length === 0 ? "\n    no code" : ""}`);
    for (const [file, own] of files) {
      console.info(`    ${file}`);
      for (const [reason, parts] of Map.groupBy(own, ({ id }) => ids.get(id) ?? "")) console.info(`        ${parts.map((symbol) => (symbol.id === file ? "the file itself" : symbol.name)).join(", ")} (${reason})`);
    }

    const free = ties.free.get(key) ?? [];

    if (isAsked && free.length > 0) console.info(`    not compared with the code: ${free.map((text) => `\`${text}\``).join(", ")}`);
  }
};

const evaluate = async (loaded: Loaded, wikiFolder: string) => {
  const [{ code: changes, pages }, examples] = await Promise.all([evaluateInThreads(loaded.project.root, wikiFolder), evaluateExamples(loaded)]);
  const { code, settings, whole, counts, broken, ignored, isEmpty } = changes;
  const sorted = [...counts].sort((a, b) => a - b);
  const alone = counts.filter((number) => number === 0).length;
  const all = [code, settings, whole, pages, examples];
  const untried = all.flatMap((result: Result) => result.untried ?? []);
  const list = (result: Result, title: string, what: string, more = "") => (result.made > 0 ? [`${title}: ${result.made - result.unnoticed.length} of ${result.made} ${what} noticed.${more}`] : []);
  const reach = ` A change sends you to ${sorted[Math.floor(sorted.length / 2)]} of ${loaded.ties.sections.size} sections in the middle case, and to ${sorted.at(-1)} at most.${alone > 0 ? ` ${count(alone, "change")} named only the file.` : ""}`;

  console.info(
    [
      ...list(code, "Code", "changes", reach),
      ...list(settings, "Settings", "changes"),
      ...list(whole, "Files that count only as a whole", "changes"),
      ...list(pages, "Pages", "mistakes in tables, signatures, names, links and commands"),
      ...list(examples, "Examples", "unknown names"),
      ...(ignored > 0 ? [`${count(ignored, "other change")} in parts that wiki.json leaves out.`] : []),
      ...(untried.length > 0 ? [`${count(untried.length, "place")} where the eval cannot make a mistake: ${untried.join(", ")}`] : []),
      ...(broken > 0 ? [`${count(broken, "other change")} left no valid file.`] : []),
    ].join("\n"),
  );
  fail(all.flatMap(({ unnoticed }) => unnoticed).map((place) => `Nothing notices this change: ${place}`));
  if (isEmpty) fail(["There was no code to change. Check api and ignore in wiki.json."]);
};

const run = async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { wiki: { type: "string", default: ".wiki" }, help: { type: "boolean", default: false } } });
  const [command, ...names] = positionals;
  const most = command === "accept" ? Infinity : command === "map" ? 1 : 0;

  if (values.help) return console.info(USAGE);
  if (!command || !["check", "write", "accept", "map", "eval"].includes(command) || names.length > most) {
    console.error(USAGE);
    process.exitCode = 1;

    return;
  }

  const root = process.cwd();
  const wikiFolder = resolve(root, values.wiki);
  const loaded = load(root, wikiFolder);

  if (command === "write") return write(loaded);
  if (command === "map") return map(loaded, names[0]);
  if (command === "accept") return await accept(loaded, names);
  if (command === "eval") return (await validate(loaded)).isWrong ? undefined : await evaluate(loaded, wikiFolder);

  return await check(loaded);
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
