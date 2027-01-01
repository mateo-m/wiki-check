import { describe, expect, test } from "bun:test";

import { listProblems } from "../src/load.js";
import { type FileName, acceptAll, change, checkExamplesOf, listKeys, read, readText, run, useProject, write } from "./clock.js";

useProject();

test("pages that fit the code have no problem", async () => {
  expect(listProblems(read())).toEqual([]);
  expect(listKeys()).toEqual([]);
  expect((await checkExamplesOf(read())).problems).toEqual([]);
});

describe("a change of the code is a mistake in its table", () => {
  test.each<[string, FileName, string, string, string]>([
    ["a new property", "qml/Hand.qml", "signal stopped()", "signal stopped()\n    property int width2", "Types#hand: the table of Hand has no width2"],
    ["a second property on one line", "qml/Hand.qml", "length: 80", "length: 80; property int depth: 3", "the table of Hand has no depth"],
    ["a new signal", "qml/Hand.qml", "signal stopped()", "signal stopped()\n    signal begun()", "has no begun"],
    ["a removed property", "qml/Hand.qml", "property string label", "", "has `label`, and the code does not"],
    ["another default", "qml/Hand.qml", "length: 80", "length: 81", "the code has `81`"],
    ["a default that is a calculation", "qml/Hand.qml", "length: 80", "length: 80 * 2", "the code has `80 * 2`"],
    ["another type", "qml/Hand.qml", "property int length", "property real length", "the code has `real`"],
    ["a property that is not read-only", "qml/Hand.qml", "readonly property bool", "property bool", "the code has `bool`"],
    ["another order of parameters", "qml/Hand.qml", "start(from, to)", "start(to, from)", "`start(to, from)`"],
    ["a new type without a version", "qml/qmldir", "Hand 1.0 Hand.qml\n", "Hand 1.0 Hand.qml\nDial Hand.qml\n", "No page has <!-- api: Dial -->"],
    ["an indented function in a script", "qml/time.js", "function read", "  function write() {}\nfunction read", "has no write"],
    ["a new field", "src/index.ts", "{ readonly name", "{ readonly depth: number; readonly name", "has no depth"],
    ["a field that is required", "src/index.ts", "zone?: string | undefined", "zone: string", "the code has `string`"],
    ["another result", "src/index.ts", "clock.name.slice(0, LIMIT)", "clock.name.length", "the block of createClock is not the one of the code"],
    ["a new export", "src/index.ts", "export const createClock", "export const files = 1;\nexport const createClock", "No page has <!-- api: files -->"],
    ["a new option", "src/cli.ts", "[--zone", "[--size <n>] [--zone", "the usage text of clock"],
    ["a removed hidden name", "qml/Hand.qml", "property int turns: 0", "", "wiki.json lists Hand.turns in internal"],
  ])("%s", (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect(listProblems(read()).join("\n")).toContain(problem);
  });
});

describe("a change inside the code names its sections", () => {
  test.each<[string, FileName, string, string, readonly string[]]>([
    ["a comparison", "qml/Hand.qml", "from < to", "from <= to", ["Types#hand"]],
    ["a number in a script", "qml/time.js", "40", "41", ["Types#time"]],
    ["a constant in another file", "src/limit.ts", "24", "25", ["Library#createclock"]],
    ["an inner object", "qml/Hand.qml", "inside: 6", "inside: 7", ["Types#hand"]],
    ["a comment", "qml/Hand.qml", "// property int old: 1", "// Nothing", []],
    ["spaces", "qml/time.js", "now + 40", "now+40", []],
  ])("%s", (_name, path, find, replace, keys) => {
    change(path, find, replace);
    expect(listKeys()).toEqual([...keys]);
  });

  test.each(["src/other.ts", "src/élément.ts"])("a new file %s that no section is about", (path) => {
    write(path, "export const OTHER = 3;\n");
    expect(listProblems(read()).join("\n")).toContain(`in ${path}. Add <!-- also code: ${path} -->`);
  });
});

describe("a part that no section is about", () => {
  test.each<[string, string, string]>([
    [".github/workflows/release.yml", 'on:\n  push:\n    tags: ["v*"]\n', "No section is about on.push"],
    [" space.ts", "export const nope = 3;\n", "No section is about nope in  space.ts"],
    ["src/load.py", "from clock import run\n", "No section is about run in src/load.py"],
    ["src/broken.ts", "export const = 3;\n", "No section is about the file itself in src/broken.ts"],
  ])("%s", (path, text, problem) => {
    write(path, text);
    expect(listProblems(read()).join("\n")).toContain(problem);
  });

  test("a function in a file that two sections describe", () => {
    change("src/index.ts", "export const createClock", "export const files = () => 1;\nfunction unmentioned() { return 9; }\nexport const createClock");
    change(".wiki/Types.md", "## Time", "## Files\n\n<!-- api: files -->\n```ts generated\nfiles(): number\n```\n\n## Time");
    expect(listProblems(read()).join("\n")).toContain("No section is about unmentioned in src/index.ts. Add <!-- also code: src/index.ts#unmentioned -->");
    change(".wiki/Types.md", "## Files", "## Files\n\n<!-- also code: src/index.ts#unmentioned -->");
    expect(listProblems(read())).toEqual([]);
  });

  test("a part that wiki.json leaves out", () => {
    write("settings.yml", "server:\n  port: 1\nlevel: 2\n");
    change("wiki.json", '"tests"', '"tests","settings.yml#server"');
    expect(listProblems(read()).join("\n")).toContain("No section is about level in settings.yml");
  });
});

test("the section after a change names the line of a setting", () => {
  write("settings.yml", "server:\n  host: a\n  port: 1\n");
  change(".wiki/Home.md", "package.json, ", "package.json, settings.yml, ");
  acceptAll();
  write("settings.yml", "server:\n  host: a\n  port: 2\n");
  expect(run("check").output).toContain("server.port changed (settings.yml:3)");
});

test("a section with only a number of the code does not take that code from the section that uses it", () => {
  change("src/limit.ts", "24", "2400");
  change(".wiki/Types.md", "Reads the time. |", "Reads the time. |\n\nIt fits 2400 letters.");
  acceptAll();
  change("src/limit.ts", "2400", "2500");
  expect(listKeys()).toEqual(["Library#createclock", "Types#time"]);
});

test("an import names one file, and not each one with the same name", () => {
  write("src/more/limit.ts", "export const LIMIT = 3;\n");
  change(".wiki/Home.md", "package.json, ", "package.json, src/more/limit.ts, ");
  acceptAll();
  write("src/more/limit.ts", "export const LIMIT = 4;\n");
  expect(listKeys()).toEqual(["Home"]);
});

test("an alias has the type and the default of its target", () => {
  change("qml/Hand.qml", "    Item { property int inside: 6 }", "    property alias depth: core.inside\n    Item { id: core; property int inside: 6 }");
  run("write");
  expect(readText(".wiki/Types.md")).toContain("| `depth` | `int` | `6` |");
});

describe("a name that the code only uses", () => {
  test.each<[string, string, readonly string[]]>([
    ["an everyday word of Qt is about the section that names its type", "width: 30", ["Types#hand"]],
    ["a handler of Qt too", "Component.onCompleted: start(30, 40)", ["Types#hand"]],
    ["a word that only this place has is about each section with it", "maximumLineCount: 30", ["Types#hand", "Types#time"]],
  ])("%s", (_name, line, keys) => {
    change("qml/Hand.qml", "signal stopped()", `signal stopped()\n    ${line}`);
    change(".wiki/Types.md", "Reads the time. |", `Reads the time. |\n\nYour page needs its own \`${line.split(":")[0]}\`.`);
    acceptAll();
    change("qml/Hand.qml", "30", "31");
    expect(listKeys()).toEqual([...keys]);
  });

  test("a path that the project does not have is not about a file with the same name", () => {
    change(".wiki/Types.md", "Reads the time. |", "Reads the time. |\n\nYour module has `build/imports/Dial/qmldir`.");
    acceptAll();
    change("qml/qmldir", "1.0", "1.1");
    expect(listKeys()).toEqual(["Home"]);
  });
});

describe("a rule that the page says with other words than the code", () => {
  test("the title of a section is a name of the code", () => {
    write("src/channel.ts", "const SHORT = 1;\nconst CHANNEL = /^[a-z]+$/;\nexport const isChannel = (text: string) => CHANNEL.test(text);\n");
    change(".wiki/Home.md", "## Licence", "## The channel\n\n<!-- also code: src/channel.ts#SHORT -->\n\nIt has only small letters.\n\n## Licence");
    expect(listProblems(read())).toEqual([]);
    acceptAll();
    change("src/channel.ts" as FileName, "[a-z]", "[a-z0-9]");
    expect(listKeys()).toEqual(["Home#the-channel"]);
  });

  test("a full version in a text is the one of the setting, also in a part that wiki.json leaves out", () => {
    change("package.json", '"exports"', '"devDependencies":{"@clock/core":"5.101.2"},"exports"');
    change("wiki.json", '"tests"', '"tests","package.json#devDependencies"');
    change(".wiki/Types.md", "## Time", "## Time\n\nIt has the core of version 5.101.2.");
    acceptAll();
    change("package.json", "5.101.2", "5.102.0");
    expect(listKeys()).toEqual(["Types#time"]);
  });
});

describe("code that one section has only through a whole file or a title", () => {
  const listAbout = (id: string) => {
    const { sections } = read().ties;

    return [...sections].filter(([, tied]) => tied.has(id)).map(([key]) => key);
  };

  test("also belongs to the section that names the code in front of it", () => {
    change(".wiki/Home.md", "package.json, qml/qmldir", "package.json, qml/qmldir, src/limit.ts");
    expect(listAbout("src/limit.ts#LIMIT")).toEqual(["Home", "Library#createclock"]);
  });

  test("keeps that section when a title has the same word by chance", () => {
    change(".wiki/Home.md", "## Licence\n\n<!-- code: none -->", "## Limit");
    expect(listAbout("src/limit.ts#LIMIT")).toEqual(["Home#limit", "Library#createclock"]);
  });

  test("brings nothing else with it", () => {
    change("src/limit.ts", "24", "HOURS");
    write("src/limit.ts", `${readText("src/limit.ts")}const HOURS = 24;\n`);
    change(".wiki/Home.md", "package.json, qml/qmldir", "package.json, qml/qmldir, src/limit.ts");
    expect(listAbout("src/limit.ts#HOURS")).toEqual(["Home"]);
  });

  test("does not go to a section only because it is in the same file", () => {
    expect(listAbout("qml/Hand.qml#Item.inside")).toEqual(["Types#hand"]);
    change(".wiki/Home.md", "package.json, qml/qmldir", "package.json, qml/qmldir, qml/Hand.qml");
    expect(listAbout("qml/Hand.qml#Item.inside")).toEqual(["Home"]);
  });

  test("belongs only to a section that names it", () => {
    change(".wiki/Home.md", "package.json, qml/qmldir", "package.json, qml/qmldir, src/limit.ts#LIMIT");
    expect(listAbout("src/limit.ts#LIMIT")).toEqual(["Home"]);
  });
});

test("a version in the text counts next to a marker too", () => {
  write(".github/workflows/ci.yml", "jobs:\n  check:\n    steps:\n      - uses: a/b@v1\n        with:\n          bun-version: 1.4.5\n");
  change(".wiki/Home.md", "package.json, qml/qmldir", "package.json, qml/qmldir, .github/workflows/ci.yml");
  change(".wiki/Types.md", "## Time", "## Tests\n\n<!-- code: qml/Hand.qml#length -->\n\nThe tests run on Bun 1.4.5.\n\n## Time");
  acceptAll();
  write(".github/workflows/ci.yml", readText(".github/workflows/ci.yml").replace("1.4.5", "1.4.6"));
  expect(listKeys()).toEqual(["Home", "Types#tests"]);
});
