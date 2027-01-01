import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Entry } from "../src/api.js";
import { evaluateExamples } from "../src/evaluate.js";
import { load } from "../src/load.js";
import { matchPart, runGit } from "../src/project.js";
import { type CodeFile, readCode } from "../src/symbols.js";
import { findCallProblem, readCall, splitCommands } from "../src/usage.js";

const toHashes = (file?: CodeFile) => [file?.rest, ...(file?.symbols.map(({ id, hash }) => [id, hash]) ?? [])];
const hashesOf = (path: string, text: string) => readCode([{ path, text }]).map(toHashes);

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
    ["the order of two functions", "a.ts", "const a = () => 1;\nconst b = () => 2;", "const b = () => 2;\nconst a = () => 1;"],
    ["the order of two imports", "a.ts", 'import { a } from "a";\nimport { b } from "b";\na(b);', 'import { b } from "b";\nimport { a } from "a";\na(b);'],
    ["an empty place in a list", "a.ts", "const a = [1,,];", "const a = [1,];"],
    ["a line break before ++", "a.ts", "const f = () => { a\n++b };", "const f = () => { a++\nb };"],
    ["a space in ++", "a.ts", "const f = () => { a + +b };", "const f = () => { a ++b };"],
    ["the space in JSX", "a.tsx", "const a = <div>Save now</div>;", "const a = <div> Save  now </div>;"],
    ["the space in a template", "a.ts", "const a = `x  y`;", "const a = `x y`;"],
    ["the order of two fields of a class", "a.ts", "class A { a = 1; b = this.a; }", "class A { b = this.a; a = 1; }"],
    ["the end of a block in Python", "a.py", "if a:\n  b\nc\n", "if a:\n  b\n  c\n"],
    ["the order of two modules in Python", "a.py", "import alpha, beta\nalpha\nbeta\n", "import beta, alpha\nalpha\nbeta\n"],
    ["the order of two lines in Python", "a.py", 'mode = "safe"\nselected = mode\nmode = "fast"\n', 'mode = "safe"\nmode = "fast"\nselected = mode\n'],
    ["a line break in QML", "A.qml", "Item { a: x\n + y }", "Item { a: x + y }"],
    ["a large number", "a.json", '{"a":9007199254740992}', '{"a":9007199254740993}'],
    ["a comma that JSON does not allow", "a.json", '{"a":1}', '{"a":1,}'],
    ["the key __proto__", "a.json", '{"a":1}', '{"a":1,"__proto__":{"b":1}}'],
    ["another form of a number", "a.yml", "a: 1\n", "a: 1.0\n"],
    ["a text in YAML that looks like a comment", "a.yml", "a: |\n  # x\n  b\n", "a: |\n  b\n"],
    ["the space in a text file", "a.txt", "OK\n", " OK \n"],
    ["the settings of the check", "wiki.json", "{}", '{"ignore":[]}'],
    ["a comma after the last parameter of a type", "a.tsx", "const a = <T,>(b: T) => b;", "const a = <T>(b: T) => b;</T>;"],
    ["an empty place at the end of a pattern", "a.ts", "const [a,,] = b;", "const [a,] = b;"],
    ["code behind another line end", "a.js", "a(); // one\u2028b(1);", "a(); // one\u2028b(2);"],
    ["code behind an old line end", "a.js", "a(); // one\rb(1);", "a(); // one\rb(2);"],
    ["code behind another line end in QML", "A.qml", "Item { a: 1 // one\u2029 b: 1\n}", "Item { a: 1 // one\u2029 b: 2\n}"],
    ["a pattern behind a block in QML", "A.qml", 'Item { function f() { if (a) {} /"/.test(b); g("/*x*/") } }', 'Item { function f() { if (a) {} /"/.test(b); g("/*y*/") } }'],
    ["a text after a division of a counter", "A.qml", 'Item { a: b++ / 2; c: "/ //x" }', 'Item { a: b++ / 2; c: "/ //y" }'],
    ["a text after a division of a name that is a keyword", "A.qml", 'Item { a: b.in / 2; c: "/ //x" }', 'Item { a: b.in / 2; c: "/ //y" }'],
    ["a pattern in a template in QML", "A.qml", 'Item { a: `${ (() => { {} /"/.test(b); return "//x" })() }` }', 'Item { a: `${ (() => { {} /"/.test(b); return "//y" })() }` }'],
    ["the name of a file in .import", "a.js", '.import "a b.js" as A\n', '.import "ab.js" as A\n'],
    ["a last comma that makes a tuple in Python", "a.py", "a = (1,)\n", "a = (1)\n"],
    ["a module that only loads", "a.ts", "", 'import {} from "./b.js";'],
    ["a comment that the compiler of JSX reads", "a.tsx", "/* @jsx left */\nconst a = <div/>;", "/* @jsx right */\nconst a = <div/>;"],
    ["a comment that switches the types off", "a.ts", "// @ts-nocheck\nconst a = 1;", "const a = 1;"],
    ["a comment that brings types", "a.ts", '/// <reference types="bun" />\nconst a = 1;', '/// <reference types="node" />\nconst a = 1;'],
    ["a comment that a bundler reads in front of a call", "a.ts", "const a = /* @__PURE__ */ b();", "const a = b();"],
    ["a comment that a bundler keeps in the file", "a.ts", "//! One\nconst a = 1;", "//! Two\nconst a = 1;"],
    ["a license in a script", "a.js", "/*\nCopyright (c) 2025 One\n*/\nvar a = 1;", "/*\nCopyright (c) 2026 One\n*/\nvar a = 1;"],
    ["the later lines of a license", "a.js", "// MIT License\n// one\nvar a = 1;", "// MIT License\n// two\nvar a = 1;"],
    ["a license in QML", "a.qml", "// Copyright One\nItem { }", "// Copyright Two\nItem { }"],
    ["a license at the end of QML", "a.qml", "Item { }\n// SPDX-License-Identifier: MIT", "Item { }\n// SPDX-License-Identifier: ISC"],
    ["the description of a Python file", "a.py", '"""One"""\na = 1\n', '"""Two"""\na = 1\n'],
    ["a license in Python", "a.py", "# Copyright One\na = 1\n", "# Copyright Two\na = 1\n"],
    ["the later lines of a license in Python", "a.py", "# MIT License\n# one\na = 1\n", "# MIT License\n# two\na = 1\n"],
    ["a comment for the whole function", "a.ts", "/* @__NO_SIDE_EFFECTS__ */\nfunction a() {}", "function a() {}"],
    ["the name of a bundle", "a.ts", 'const a = import(/* webpackChunkName: "a" */ "./a.js");', 'const a = import(/* webpackChunkName: "b" */ "./a.js");'],
    ["a comment that switches off one line", "a.ts", "const a = 1;\n// @ts-ignore\nconst b: string = a;", "const a = 1;\nconst b: string = a;"],
    ["a license that stays in the bundle", "a.ts", "/*! MIT */\nconst a = 1;", "const a = 1;"],
    ["a comment that hides a type", "a.ts", "export type A = {\n  /** @internal */\n  b: 1;\n};", "export type A = {\n  /** One */\n  b: 1;\n};"],
    ["another program that starts a script", "a.ts", "#!/usr/bin/env bun\na();", "#!/usr/bin/env node\na();"],
    ["another program that starts a Python script", "a.py", "#!/usr/bin/env python3\na()\n", "#!/usr/bin/env python2\na()\n"],
    ["another encoding of a Python script", "a.py", "# coding: utf-8\na()\n", "# coding: latin-1\na()\n"],
    ["what a Python script installs", "a.py", '# /// script\n# dependencies = ["one"]\n# ///\na()\n', '# /// script\n# dependencies = ["two"]\n# ///\na()\n'],
  ])("changes with %s", (_name, path, before, after) => {
    expect(hashesOf(path, after)).not.toEqual(hashesOf(path, before));
  });

  test.each<[string, string, string, string]>([
    ["other line ends", "a.ts", "const a = () => {\n  b();\n};\n", "const a = () => {\r\n  b();\r\n};\r\n"],
    ["a comment before .pragma", "a.js", "// one\n.pragma library\nvar a = 1;", ".pragma library\n\nvar a = 1;"],
    ["spaces", "a.ts", "const a=f(1,2)+`${ b+c }`", "const a = f(1, 2) + `${b + c}`"],
    ["empty lines", "a.ts", "class A { a\n b = 1 }", "class A {\n  a\n\n  b = 1\n}"],
    ["spaces in QML", "A.qml", "Item { a: 1+2; b: 3 }", "Item { a: 1 + 2; b:3 }"],
    ["spaces in JSON", "a.json", '{"a":1,"b":[1, 2]}', '{\n  "a": 1,\n  "b": [1,2]\n}'],
    ["a comment in JSON", "a.jsonc", '{"a":1} // one', '{"a":1}'],
    ["spaces and comments in Python", "a.py", "a = f(1,2)\n\n# one\nb = (1, \\\n  2)\n", "a=f( 1, 2 )  # é 😀\nb = (1,\n  # two\n  2)\n"],
    ["the version of the package", "package.json", '{"name":"a","version":"1.0.0"}', '{"name":"a","version":"1.0.1"}'],
    ["a comment in YAML", "a.yml", "a: 1 # one\n", "a: 1\n"],
    ["a comment below a license", "a.js", "// MIT License\n\n// one\nvar a = 1;", "// MIT License\n\n// two\nvar a = 1;"],
    ["a comment that only names an instruction", "a.ts", "const a = 1; // Not @jsx, and no @ts-nocheck", "const a = 1;"],
    ["a comment about the encoding further down", "a.py", "a()\nb()\n# coding: latin-1\n", "a()\nb()\n"],
  ])("stays with %s", (_name, path, before, after) => {
    expect(hashesOf(path, after)).toEqual(hashesOf(path, before));
  });

  // No list of cases reaches what its author did not think of, so this one changes the files of this project at random places.
  test.each(["**/*.ts", "**/*.py", "**/*.{json,yml}"])("changes with any letter in %s", (pattern) => {
    const root = join(import.meta.dir, "..");
    const files = [...new Bun.Glob(pattern).scanSync({ cwd: root, dot: true })].filter((path) => !/node_modules|dist|\.wiki|lock\.json/.test(path)).map((path) => ({ path: path.replaceAll("\\", "/"), text: readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n") }));
    let place = 1;

    const edits = Array.from({ length: 600 }, () => {
      place = (place * 48_271) % 2_147_483_647;

      const { path, text } = files[place % files.length] as { path: string; text: string };
      const at = place % text.length;

      return { path, text, at, line: text.split("\n")[text.slice(0, at).split("\n").length - 1] ?? "", after: `${text.slice(0, at)}${text[at] === "q" ? "z" : "q"}${text.slice(at + 1)}` };
    }).filter(({ text, at, line }) => /\S/.test(text[at] ?? "") && !/\/\/|\/\*|^\s*\*|#|"version"/.test(line));
    const before = new Map(readCode(files).map((file) => [file.path, JSON.stringify(toHashes(file))]));
    const after = readCode(edits.map(({ path, after: text }) => ({ path, text })));

    expect(edits.length).toBeGreaterThan(300);
    expect(edits.filter(({ path }, index) => before.get(path) === JSON.stringify(toHashes(after[index]))).map(({ path, line }) => `${path}: ${line}`)).toEqual([]);
  }, 30_000);

  test("a file that nothing can read is one part", () => {
    expect(readCode([{ path: "a.ts", text: "const a = (;" }])[0]).toMatchObject({ isOpaque: true, symbols: [{ id: "a.ts" }] });
  });
});

test.each<[string, string]>([
  ["a counter at the end of a line", "onA: count++\n property int b: 1"],
  ["a condition in front of its line", "onA: if (a)\n    run()\n property int b: 1"],
  ["a second way in front of its line", "onA: if (a) run()\n else\n    stop()\n property int b: 1"],
  ["a call at the end of a line", "a: run()\n property int b: 1"],
])("the reader of QML knows where a value ends with %s", (_name, text) => {
  const [file] = readCode([{ path: "A.qml", text: `Item {\n ${text}\n}\n` }]);

  expect(file?.isOpaque).toBeUndefined();
  expect(file?.symbols.find(({ id }) => id.endsWith("#b"))).toMatchObject({ line: text.split("\n").length + 1 });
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
  ".wiki/Home.md": "```qml\n// Such as Item {\nItem { Timer { interval: 100; running: true; onTriggered: missingObject.fire() } }\n```\n\n```js\nfunction load() { return new MissingHttp(); }\n```\n",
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
    expect(find("Options")?.members.map(({ label, type }) => [label, type])).toEqual([["value", "`string | undefined`"], ["zone", "`string`, optional"]]);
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
    expect(await evaluateExamples(read())).toEqual({ made: 4, unnoticed: [], untried: [] });
  });
});
