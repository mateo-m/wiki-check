import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Entry } from "../src/api.js";
import { evaluateExamples } from "../src/evaluate.js";
import { load } from "../src/load.js";
import { matchPart, runGit } from "../src/project.js";
import { readCode } from "../src/symbols.js";
import { findCallProblem, readCall, splitCommands } from "../src/usage.js";

const hashesOf = (path: string, text: string) => Object.fromEntries((readCode([{ path, text }])[0]?.symbols ?? []).map(({ id, hash }) => [id, hash]));

describe("the hash of a file", () => {
  test.each<[string, string, string, string]>([
    ["a line break after return", "a.ts", "function f() { return 42; }", "function f() { return\n42; }"],
    ["the order of two calls", "a.ts", "const one = calls.push(1);\nconst two = calls.push(2);", "const two = calls.push(2);\nconst one = calls.push(1);"],
    ["an export that is only a type", "a.ts", 'export { Timer } from "./b.js";', 'export type { Timer } from "./b.js";'],
    ["one name that is only a type", "a.ts", 'export { Timer, a } from "./b.js";', 'export { type Timer, a } from "./b.js";'],
    ["the order of two items", "A.qml", "Row { Text { id: a; text: \"A\" } Text { id: b; text: \"B\" } }", "Row { Text { id: b; text: \"B\" } Text { id: a; text: \"A\" } }"],
    ["an import of all names", "a.py", "from stable import *\ndef answer(): return current()\n", "from beta import *\ndef answer(): return current()\n"],
    ["a file with only an import", "a.py", "from app import run\n", "from app import stop\n"],
    ["a value in a second document of the same name", "a.json", '{"limits.port":42,"limits":{"port":82}}', '{"limits.port":43,"limits":{"port":82}}'],
    ["a version in another file than the package", "a.yml", "project:\n  version: 42\n", "project:\n  version: 43\n"],
    ["the tags of a release", ".github/workflows/release.yml", 'on:\n  push:\n    tags: ["v*"]\n', 'on:\n  push:\n    tags: ["build-*"]\n'],
    ["a file with a mistake", "a.ts", "const a = 1; }", "const a = 2; }"],
    ["a QML file with a mistake", "A.qml", "Item { width: 1", "Item { width: 2"],
  ])("changes with %s", (_name, path, before, after) => {
    expect(hashesOf(path, after)).not.toEqual(hashesOf(path, before));
  });

  test.each<[string, string, string, string]>([
    ["other line ends", "a.ts", "const a = () => {\n  b();\n};\n", "const a = () => {\r\n  b();\r\n};\r\n"],
    ["a trailing comma", "a.ts", "call(a, b);", "call(\n  a,\n  b,\n);"],
    ["the order of two functions", "a.ts", "const a = () => 1;\nconst b = () => 2;", "const b = () => 2;\nconst a = () => 1;"],
    ["the version of the package", "package.json", '{"name":"a","version":"1.0.0"}', '{"name":"a","version":"1.0.1"}'],
    ["a comment in YAML", "a.yml", "a: 1 # one\n", "a: 1\n"],
  ])("stays with %s", (_name, path, before, after) => {
    expect(hashesOf(path, after)).toEqual(hashesOf(path, before));
  });

  test("a file that nothing can read is one part", () => {
    expect(readCode([{ path: "a.ts", text: "const a = (;" }])[0]).toMatchObject({ isOpaque: true, symbols: [{ id: "a.ts" }] });
  });
});

test("a pattern can name a part of a file", () => {
  expect(matchPart("package.json#devDependencies.bun", "package.json#devDependencies")).toBe(true);
  expect(matchPart("package.json#dependencies.bun", "package.json#devDependencies")).toBe(false);
  expect(matchPart("package.json", "package.json#devDependencies")).toBe(false);
});

describe("a call of a command", () => {
  const command = { name: "clock", usage: "Usage: clock user add <name> --role <role> [--force]\n       clock status [--level <n>]" };
  const findProblems = (text: string) => splitCommands(text).flatMap((line) => {
    const call = readCall(line);

    return call.name === "clock" ? (findCallProblem(command, call.args) ?? []) : [];
  });

  test.each(["clock user add Bob --role admin", "clock status; echo ok", "clock status --level 3 && ls", "bunx clock user add Bob --role=admin --force", "echo clock user reset"])("%s is right", (line) => {
    expect(findProblems(line)).toEqual([]);
  });

  test.each(["clock user add Bob", "echo start; clock user reset Bob", "bun x clock user reset Bob", "clock user reset Bob", "clock status --level --bad", "clock user add Bob --role admin --force=whoops"])("%s is wrong", (line) => {
    expect(findProblems(line)).toHaveLength(1);
  });
});

const FILES = {
  "package.json": JSON.stringify({ name: "clock", type: "module", exports: "./src/index.ts", repository: "someone/clock" }),
  "wiki.json": JSON.stringify({ api: [{ qml: "qml" }, { exports: "src/index.ts" }] }),
  "README.md": "# clock\n",
  "src/index.ts": `export type Options = { value: string | undefined; zone?: string };
export type { Options as Settings };
export class Timer { constructor(readonly step: number) {} private secret = 1; static now(): number { return 1; } start(): void {} }
export enum Kind { Day = 1, Night = 2 }
`,
  "qml/qmldir": "Hand 1.0 Hand.qml\n",
  "qml/Hand.qml": 'import QtQuick 2.15\nItem {\n    enum Side { Left, Right }\n    property string label: "a  b"\n    signal fired(int count)\n}\n',
  ".wiki/Home.md": "```qml\nItem { Timer { interval: 100; running: true; onTriggered: missingObject.fire() } }\n```\n\n```js\nfunction load() { return new MissingHttp(); }\n```\n",
  ".wiki/Files.md": 'Save this as `math.ts`:\n\n```ts\nexport const twice = (n: number) => n * 2;\n```\n\nThen `run.ts`:\n\n```ts\nimport { twice } from "./math.js";\n\ntwice(3);\n```\n',
};

describe("a project", () => {
  let root: string;
  let entries: readonly Entry[];

  const read = () => load(root, join(root, ".wiki"));
  const find = (name: string) => entries.find((entry) => entry.name === name);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wiki-check-"));
    for (const [path, text] of Object.entries({ ...FILES, ".gitignore": ".wiki/\n.wiki-examples-*/\n" })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    runGit(root, "init", "-q", "--template=");
    runGit(join(root, ".wiki"), "init", "-q", "--template=");
    entries = read().api.entries;
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("keeps `undefined` in the type of a required field", () => {
    expect(find("Options")?.members.map(({ label, type }) => [label, type])).toEqual([["value", "`string \\| undefined`"], ["zone", "`string`, optional"]]);
  });

  test("names an export by each of its names", () => {
    expect(find("Settings")).toBeDefined();
  });

  test("shows what users of a class and an enum can reach", () => {
    expect(find("Timer")?.members.map(({ label }) => label)).toEqual(["new Timer(step: number)", "Timer.now", "step", "start"]);
    expect(find("Kind")?.members.map((member) => [member.label, member.default])).toEqual([["Day", "`1`"], ["Night", "`2`"]]);
  });

  test("keeps the texts, the parameters and the enums of a QML type", () => {
    expect(find("Hand")?.members.map((member) => [member.label, member.type, member.default])).toEqual([
      ["Side", "`enum { Left, Right }`", ""],
      ["label", "`string`", '`"a  b"`'],
      ["fired(int count)", "", ""],
    ]);
  });

  test("the eval of the examples counts each one that has a name to break", async () => {
    const { project, api } = read();

    expect(await evaluateExamples(project, api)).toEqual({ damaged: 4, unnoticed: [] });
  });
});
