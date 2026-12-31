#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { updatePages } from "./compare.js";
import { evaluateCode, evaluateExamples, evaluatePages } from "./evaluate.js";
import { checkExamples } from "./examples.js";
import { type Loaded, listPending, listProblems, load } from "./load.js";
import { type Change, LOCK_FILE, createEntries, readLock, writeLock, writeWhole } from "./lock.js";
import { findLastCommit, hasCommit, matchPart, matchPath, runGit } from "./project.js";
import type { CodeSymbol } from "./symbols.js";

const USAGE = `Usage: wiki-check check [--wiki <folder>]
       wiki-check write [--wiki <folder>]
       wiki-check accept [<section> ...] [--wiki <folder>]
       wiki-check map [<name>] [--wiki <folder>]
       wiki-check eval [--wiki <folder>]

check   Compares the pages with the code, runs the examples, and lists the
        sections whose code or text changed since someone last read them.
write   Writes the names, types, defaults, signatures and usage texts of the
        code into the pages.
accept  Says that you read these sections and that they are right, such as
        Options#travel, or Options for the whole page. Without a name it
        accepts everything, and only in a project that has no lock yet.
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

const describeChange = ({ key, kind, hasNewText, changed, added, removed }: Change) => {
  if (kind !== "changed") return `${key} is ${kind}`;

  return [
    key,
    ...(hasNewText ? ["its text changed"] : []),
    ...describeParts(changed, (name, place) => `${name} changed (${place})`),
    ...describeParts(added, (name, place) => `it is now also about ${name} (${place})`),
    ...removed.map((id) => `${id} is gone`),
  ].join("\n    ");
};

const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

/** Finds everything that is wrong for certain, so no command goes on from a page with a mistake. */
const validate = async (loaded: Loaded) => {
  const { problems, checked, unchecked } = await checkExamples(loaded.project, loaded.api);

  return { isWrong: fail([...listProblems(loaded), ...problems]), checked, unchecked };
};

/** The lock names the sections that name the code. Others can tell something about it without a name. */
const showFurther = ({ ties }: Loaded, pending: readonly Change[]) => {
  const keys = ties.listFurther(pending.flatMap(({ changed }) => changed.map(({ id }) => id)));

  if (keys.length > 0) console.error(`\n${count(keys.length, "other section")} about code that uses these parts: ${keys.join(", ")}\n`);
};

const check = async (loaded: Loaded) => {
  const { project, ties } = loaded;
  const pending = listPending(loaded);
  const lock = readLock(project.root);

  if (pending.length > 0) {
    const last = findLastCommit(project.root, LOCK_FILE);

    console.error(`${count(pending.length, "section")} to read again. ${last ? `See what changed with \`git diff ${last}\`. ` : ""}Correct each one that is wrong, then run \`wiki-check accept\` with its name.\n`);
    fail(pending.map(describeChange));
    showFurther(loaded, pending);
  }

  const { checked, unchecked } = await validate(loaded);

  if (pending.length === 0 && lock.wiki !== runGit(project.wikiFolder, "rev-parse", "HEAD")) fail([`${LOCK_FILE} belongs to another commit of the wiki. Run \`wiki-check accept\`.`]);
  if (process.exitCode) return;
  console.info(`${count(ties.sections.size, "section")} read since their code last changed. ${count(checked, "example")} checked${unchecked.length > 0 ? `, ${unchecked.length} not: ${unchecked.join("; ")}` : ""}.`);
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

const accept = async (loaded: Loaded, names: readonly string[]) => {
  const { project, ties } = loaded;

  if ((await validate(loaded)).isWrong) return;

  const { wiki, sections } = readLock(project.root);

  if (runGit(project.wikiFolder, "status", "--porcelain")) throw new Error(`Commit the wiki first, because ${LOCK_FILE} names its commit`);

  const now = createEntries(project, ties);
  const pending = listPending(loaded).map(({ key }) => key);
  const isFirst = Object.keys(sections).length === 0;

  // A clone of another wiki can have the same pages.
  if (/^[\da-f]{40}$/.test(wiki) && !hasCommit(project.wikiFolder, wiki)) throw new Error(`${LOCK_FILE} belongs to the commit ${wiki}, and the wiki in ${project.wikiFolder} does not have it. Fetch it, or clone the right wiki.`);

  if (names.length === 0 && !isFirst && pending.length > 0) throw new Error(`Name the sections that you read: ${pending.join(", ")}`);

  const matches = (key: string) => names.length === 0 || names.some((name) => key === name || key.startsWith(`${name}#`));
  const unknown = names.filter((name) => !pending.some((key) => key === name || key.startsWith(`${name}#`)));

  if (unknown.length > 0) throw new Error(`Nothing to accept in ${unknown.join(", ")}. ${pending.length > 0 ? `These wait: ${pending.join(", ")}` : "No section waits."}`);

  const accepted = pending.filter(matches);
  const kept = Object.entries(sections).filter(([key]) => !accepted.includes(key));

  writeLock(project.root, { wiki: runGit(project.wikiFolder, "rev-parse", "HEAD"), sections: Object.fromEntries([...kept, ...accepted.flatMap((key) => (now[key] ? [[key, now[key]] as const] : []))]) });
  console.info(`Accepted ${count(accepted.length, "section")}. ${pending.length - accepted.length} left.`);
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

const evaluate = async (loaded: Loaded) => {
  const { project, code, api, ties } = loaded;
  const isIgnored = (id: string) => project.config.ignore?.some((pattern) => matchPath(id.split("#")[0] ?? "", pattern) || matchPart(id, pattern)) ?? false;
  const { damaged, unnoticed, counts, broken, whole } = evaluateCode(code, project.files, ties, isIgnored);
  const pages = evaluatePages(project, code, api);
  const examples = await evaluateExamples(project, api);
  const sorted = [...counts].sort((a, b) => a - b);

  console.info(`Changes of the code: ${damaged - unnoticed.length} of ${damaged} noticed. A change sends you to ${sorted[Math.floor(sorted.length / 2)] ?? 0} of ${ties.sections.size} sections in the middle case, and to ${sorted.at(-1) ?? 0} at most.`);
  console.info(`Not counted: ${count(broken, "change")} that left no valid file${whole.length > 0 ? `, and these files, which count only as a whole: ${whole.join(", ")}` : ""}.`);
  console.info(`Mistakes in tables, signatures, names and links: ${pages.damaged - pages.unnoticed.length} of ${pages.damaged} noticed.`);
  console.info(`Unknown names in examples: ${examples.damaged - examples.unnoticed.length} of ${examples.damaged} noticed.`);
  fail([...unnoticed, ...pages.unnoticed, ...examples.unnoticed].map((place) => `Nothing notices this change: ${place}`));
  if (damaged === 0) fail(["There was no code to change. Check api and ignore in wiki.json."]);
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
  const loaded = load(root, resolve(root, values.wiki));

  if (command === "write") return write(loaded);
  if (command === "map") return map(loaded, names[0]);
  if (command === "accept") return await accept(loaded, names);
  if (command === "eval") return (await validate(loaded)).isWrong ? undefined : await evaluate(loaded);

  return await check(loaded);
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
