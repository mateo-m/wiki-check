import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { damageCode, evaluateCode, evaluateExamples, evaluatePages } from "../src/evaluate.js";
import { LOCK_FILE } from "../src/lock.js";
import { canStillOpen } from "../src/names.js";
import { evaluateInThreads } from "../src/shares.js";
import { change, read, root, run, useProject, write } from "./clock.js";

useProject();

const listTexts = (text: string) => damageCode({ path: "A.qml", text }).map((damage) => damage.getText()).filter((after) => canStillOpen(text, after));

test("the eval finds every mistake that it makes", () => {
  const { code, settings, whole } = evaluateCode(read());
  const pages = evaluatePages(read());

  expect([code, settings, whole, pages].flatMap(({ unnoticed }) => unnoticed)).toEqual([]);
  expect(code.made).toBeGreaterThan(20);
  expect(settings.made).toBeGreaterThan(3);
  expect(pages.made).toBeGreaterThan(30);
});

test("all threads together make the same changes as one", async () => {
  const { code, pages } = await evaluateInThreads(read());
  const alone = evaluateCode(read());
  const inOrder = (counts: readonly number[]) => counts.toSorted((a, b) => a - b);

  expect({ ...code, counts: inOrder(code.counts) }).toMatchObject({ ...alone, counts: inOrder(alone.counts) });
  expect(pages).toEqual(evaluatePages(read()));
});

test("the threads use what the command read, also when a file changes after that", async () => {
  const loaded = read();
  const before = evaluatePages(loaded);

  write(".wiki/Home.md", "Nothing.\n");
  expect((await evaluateInThreads(loaded)).pages).toEqual(before);
});

const THREADS = Math.min(availableParallelism(), 8);

test("the eval fails and stops all threads when one thread fails", async () => {
  const terminate = spyOn(Worker.prototype, "terminate");
  const loaded = read();
  const opaque = loaded.code.find(({ isOpaque }) => isOpaque)?.path;

  // Only the thread that changes this file misses it.
  await expect(evaluateInThreads({ ...loaded, project: { ...loaded.project, files: loaded.project.files.filter(({ path }) => path !== opaque) } })).rejects.toThrow();
  expect(terminate).toHaveBeenCalledTimes(THREADS);
  terminate.mockRestore();
});

test("the eval stops the other threads when the last one cannot start", async () => {
  const terminate = spyOn(Worker.prototype, "terminate");
  const loaded = read();
  let copies = 0;
  const project = {
    ...loaded.project,
    get paths() {
      if (++copies === THREADS) throw new Error("no more threads");

      return loaded.project.paths;
    },
  };

  await expect(evaluateInThreads({ ...loaded, project })).rejects.toThrow("no more threads");
  expect(terminate).toHaveBeenCalledTimes(THREADS - 1);
  terminate.mockRestore();
});

test("the eval finds a wrong name in a heading, which also renames the section", () => {
  change(".wiki/Library.md", "## createClock\n", "## `createClock(clock)`\n");

  const { made, unnoticed } = evaluatePages(read());

  expect(unnoticed).toEqual([]);
  expect(made).toBeGreaterThan(30);
});

test.each<[string, string, string]>([
  ["a name that is also in a quoted example", "<!-- code: none -->\n\nFree for everyone.", "<!-- code: src/limit.ts -->\n\n> ~~~text\n> `LIMIT`\n> ~~~\n\nFree for `LIMIT`."],
  ["a link next to a page with a name like a wrong one", "Free for everyone.", "[Home](Home) and [more](Gone1)."],
  ["a command that also stands in the output before it", "<!-- code: none -->\n\nFree for everyone.", "<!-- code: none -->\n\n```text\nclock stop\n```\n\n```sh\nclock stop\n```"],
  ["a link that is its own text", "Free for everyone.", "<https://github.com/someone/clock/wiki/Types>"],
  ["a link with its address in another place", "Free for everyone.", "[See the types][types]\n\n[types]: Types"],
])("the eval finds %s", (_name, find, replace) => {
  write(".wiki/Gone1.md", "<!-- code: none -->\n\nNothing.\n");

  const { made } = evaluatePages(read());

  change(".wiki/Home.md", find, replace);

  const after = evaluatePages(read());

  expect(after).toMatchObject({ unnoticed: [], untried: [] });
  expect(after.made).toBeGreaterThan(made);
});

test("the eval says which example it cannot give a mistake", async () => {
  change(".wiki/Types.md", "## Time", "```qml\nComponent { Item { width: 4 } }\n```\n\n## Time");

  expect(await evaluateExamples(read())).toMatchObject({ unnoticed: [], untried: ["an example of Types#hand"] });
});

describe("the eval counts no change after which Qt does not open the file", () => {
  const FILE = `import QtQuick 2.15
Rectangle {
    id: root
    property int count: 3
    property alias inner: child.color
    property bool open
    onCountChanged: if (count > 2) { let now = count; let next = now + 1; count = next; } else count++
    signal done(int count)
    onDone: open = !open
    Item { Rectangle { id: child; color: "red" } }
}
`;

  test.each<[string, string, string]>([
    ["a type without the property", "Rectangle {\n    id: root", "Rectangles {\n    id: root"],
    ["a name that a handler needs", "int count: 3", "int countX: 3"],
    ["a name that an alias needs", "id: child", "id: childX"],
    ["a signal that a handler needs", "signal done", "signal doneX"],
    ["a name that is there twice", "let next", "let now"],
    ["a name that is a type", "= next;", "= int;"],
  ])("%s", (_name, find, replace) => {
    expect(FILE).toContain(find);
    expect(listTexts(FILE)).not.toContain(FILE.replace(find, replace));
  });

  test.each([["property real size: 2.5", "property int size: 2.5"], ["property var size: 2", "property string size: 2"], ['property color shade: "red"', 'property color shade: "red2"'], ['property date today: "2026-01-01"', 'property date today: "2026-01-01x"']])("%s", (line, wrong) => {
    const file = FILE.replace("property bool open", `property bool open; ${line}`);

    expect(listTexts(file)).not.toContain(file.replace(line, wrong));
  });

  test.each<[string, string, string]>([
    ["a number", "count: 3", "count: 13"],
    ["another type of a property", "property bool open", "property var open"],
    ["a counter", "count++", "count--"],
    ["a name that nothing else needs", "property bool open", "property bool openX"],
    ["a color", '"red"', '"teal"'],
  ])("but it counts %s", (_name, find, replace) => {
    expect(listTexts(FILE)).toContain(FILE.replace(find, replace));
  });
});

test("the eval leaves out the parts that wiki.json ignores", () => {
  change("wiki.json", '"tests"', '"tests","package.json#repository"');

  const { settings, ignored } = evaluateCode(read());

  expect(settings.unnoticed).toEqual([]);
  expect(ignored).toBeGreaterThan(0);
});

test("a changed name in an import of many lines counts where the code uses it", () => {
  change("src/index.ts", "{ LIMIT }", "{\n  LIMIT,\n}");

  expect(evaluateCode(read()).code.unnoticed.filter((place) => /^src\/index\.ts:[1-3] /.test(place))).toEqual([]);
});

test.each(["check", "write", "accept", "map", "eval"])("the help names %s, and it takes the options of the help", (command) => {
  const { output } = run("--help");

  expect(output).toContain(`wiki-check ${command} `);
  expect([...new Set(output.match(/--\w+/g))]).toEqual(["--wiki"]);
  expect(run(command, "--wiki", ".wiki")).toMatchObject({ exitCode: 0 });
}, 60_000);

test("the eval fails when a project has no code to change", () => {
  change("wiki.json", '"tests"', '"tests","src","qml","package.json"');
  expect(existsSync(join(root, LOCK_FILE))).toBe(true);
  expect(run("eval").exitCode).toBe(1);
});
