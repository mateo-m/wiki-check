import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { evaluateCode, evaluatePages } from "../src/evaluate.js";
import { LOCK_FILE } from "../src/lock.js";
import { change, read, root, run, useProject } from "./clock.js";

useProject();

test("the eval finds every mistake that it makes", () => {
  const { code, settings, whole } = evaluateCode(read());
  const pages = evaluatePages(read());

  expect([code, settings, whole, pages].flatMap(({ unnoticed }) => unnoticed)).toEqual([]);
  expect(code.made).toBeGreaterThan(20);
  expect(settings.made).toBeGreaterThan(3);
  expect(pages.made).toBeGreaterThan(30);
});

test("the eval finds a wrong name in a heading, which also renames the section", () => {
  change(".wiki/Library.md", "## createClock\n", "## `createClock(clock)`\n");

  const { made, unnoticed } = evaluatePages(read());

  expect(unnoticed).toEqual([]);
  expect(made).toBeGreaterThan(30);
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
