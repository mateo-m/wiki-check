import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { evaluateCode, evaluatePages } from "../src/evaluate.js";
import { checkExamples } from "../src/examples.js";
import { listPending, listProblems, load } from "../src/load.js";
import { LOCK_FILE, createEntries, writeLock } from "../src/lock.js";
import { matchPath, runGit } from "../src/project.js";

const FILES = {
  "package.json": JSON.stringify({
    ...{ name: "clock", version: "1.2.0", type: "module", exports: "./src/index.ts", scripts: { wind: "bun src/cli.ts", "wind:all": "bun src/cli.ts" } },
    repository: { url: "git+ssh://git@github.com/someone/clock.git" },
  }),
  "wiki.json": JSON.stringify({
    api: [{ qml: "qml" }, { script: "qml/time.js" }, { exports: "src/index.ts" }, { command: ["bun", "src/cli.ts"], name: "clock" }],
    ignore: ["tests"],
    internal: ["Hand.turns"],
    external: { Qt: ["Item"] },
  }),
  "qml/qmldir": "Hand 1.0 Hand.qml\n",
  "qml/Hand.qml": `import QtQuick 2.15
Item {
    // property int old: 1
    property string label
    property int length: 80
    property color tint: "black"
    readonly property bool moving: false
    property int turns: 0
    signal stopped()
    function start(from, to) { var length = 2; if (from < to) stopped(); }
    Item { property int inside: 6 }
}
`,
  "qml/time.js": ".pragma library\nfunction read(now) { return now + 40; }\n",
  "src/index.ts": `import { LIMIT } from "./limit.js";
export type Clock = { readonly name: string; readonly zone?: string | undefined; readonly size?: "big" | "small" };
export const createClock = (clock: Clock) => clock.name.slice(0, LIMIT);
`,
  "src/limit.ts": "export const LIMIT = 24;\n",
  "src/cli.ts": 'console.log("Usage: clock make --name <name> [--zone <zone>]\\n       clock stop");\n',
  "tests/clock.test.ts": "const createLongName = () => 1;\ncreateLongName();\n",
  "README.md": `# clock

<!-- code: none -->

See [the hand](https://github.com/someone/clock/wiki/Types#hand) and [the code](https://github.com/someone/clock/blob/main/src/index.ts).
`,
  ".wiki/Home.md": `<!-- code: package.json, qml/qmldir -->

[Types](Types) and [the hand](Types#hand)

## Licence

<!-- code: none -->

Free for everyone.
`,
  ".wiki/_Sidebar.md": "[Home](Home)\n",
  ".wiki/Library.md": `## createClock

<!-- api: createClock -->
\`\`\`ts generated
createClock(clock: Clock): string
\`\`\`

\`\`\`ts
import { createClock } from "clock";

createClock({ name: "Paris", size: "big" });
\`\`\`

<!-- api: Clock -->
| Name | Type | Meaning |
| --- | --- | --- |
| \`name\` | \`string\` | The name. |
| \`zone\` | \`string\`, optional | The zone. |
| \`size\` | \`"big" \\| "small"\`, optional | The size. |

## The command

<!-- api: clock -->
\`\`\`text generated
Usage: clock make --name <name> [--zone <zone>]
       clock stop
\`\`\`

\`\`\`sh
bunx clock make \\
  --name Paris
bun run wind
\`\`\`
`,
  ".wiki/Types.md": `## Hand

<!-- api: Hand -->
| Name | Type | Default | Meaning |
| --- | --- | --- | --- |
| \`label\` | \`string\` | \`""\` | The text. |
| \`length\` | \`int\` | \`80\` | The length. |
| \`tint\` | \`color\` | \`"black"\` | The color. |
| \`moving\` | \`bool\`, read-only | \`false\` | Whether it moves. |
| \`start(from, to)\` | | | Starts it. |
| \`stopped()\` | | | It stops. |

A \`Hand\` is an \`Item\`, and it starts with \`Hand.start\`.

## Time

<!-- api: time.js -->
| Name | Meaning |
| --- | --- |
| \`read(now)\` | Reads the time. |

\`\`\`json
{ "hand": 1 }
\`\`\`

Save this as \`math.js\`:

\`\`\`js
.pragma library

function round(now) { return Math.round(now); }
\`\`\`
`,
};

type FileName = keyof typeof FILES;

const CLI = join(import.meta.dir, "../src/cli.ts");
const template = mkdtempSync(join(tmpdir(), "wiki-check-"));

let root: string;

const write = (path: string, text: string, folder = root) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};

const readText = (path: string) => readFileSync(join(root, path), "utf8");

const change = (path: FileName, find: string, replace: string) => {
  const text = readText(path);

  expect(text).toContain(find);
  write(path, text.replace(find, () => replace));
};

const read = () => load(root, join(root, ".wiki"));
const checkExamplesOf = ({ project, api }: ReturnType<typeof read>) => checkExamples(project, api);
const listKeys = () => listPending(read()).map(({ key }) => key);

const commitWiki = (folder = root) => {
  const wiki = join(folder, ".wiki");

  runGit(wiki, "add", "--all");
  runGit(wiki, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "Change", "--allow-empty");
};

const acceptAll = (folder = root) => {
  const { project, ties } = load(folder, join(folder, ".wiki"));

  writeLock(folder, { wiki: runGit(project.wikiFolder, "rev-parse", "HEAD"), sections: createEntries(project, ties) });
};

const run = (...args: string[]) => runWith({}, ...args);

const runWith = (env: Record<string, string | undefined>, ...args: string[]) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["bun", CLI, ...args], { cwd: root, env: { ...process.env, ...env } });

  return { output: `${stdout}${stderr}`, exitCode };
};

beforeAll(() => {
  for (const [path, text] of Object.entries({ ...FILES, ".gitignore": ".wiki/\n.wiki-examples-*/\n" })) write(path, text, template);
  runGit(template, "init", "-q", "--template=");
  runGit(join(template, ".wiki"), "init", "-q", "--template=");
  // The commits of a test must not wait for the signing key of the person who runs it.
  runGit(join(template, ".wiki"), "config", "commit.gpgsign", "false");
  commitWiki(template);
  acceptAll(template);
});

afterAll(() => rmSync(template, { recursive: true, force: true }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-check-"));
  cpSync(template, root, { recursive: true });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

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
    ["src/load.py", "from clock import run\n", "No section is about the file itself in src/load.py"],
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

test("an alias has the type and the default of its target", () => {
  change("qml/Hand.qml", "    Item { property int inside: 6 }", "    property alias depth: core.inside\n    Item { id: core; property int inside: 6 }");
  run("write");
  expect(readText(".wiki/Types.md")).toContain("| `depth` | `int` | `6` |");
});

describe("a wrong page", () => {
  test.each<[string, FileName, string, string, string]>([
    ["an invented property", ".wiki/Types.md", "| `tint`", "| `shade` | `int` | `0` | x |\n| `tint`", "has `shade`, and the code does not"],
    ["a wrong type", ".wiki/Types.md", "`length` | `int`", "`length` | string", "the code has `int`"],
    ["a renamed column", ".wiki/Types.md", "| Type | Default |", "| Format | Start |", "has no column Type"],
    ["a row without a description", ".wiki/Types.md", "| The length. |", "| |", "does not say what length is"],
    ["a wrong signature", ".wiki/Library.md", "createClock(clock: Clock): string", "createClock(name: string): string", "the block of createClock"],
    ["a wrong usage text", ".wiki/Library.md", "       clock stop\n", "", "the usage text of clock"],
    ["an unknown option in a sentence", ".wiki/Types.md", "`Hand.start`", "`--title`", "no command has the option --title"],
    ["a command that does not exist", ".wiki/Types.md", "`Hand.start`", "`clock begin`", "`clock begin` is wrong"],
    ["an unknown option next to one that the code reads itself", ".wiki/Types.md", "`Hand.start`", "`--levels=2`", "no command has the option --levels"],
    ["an unknown option in an example", ".wiki/Library.md", "--name Paris", "--title Paris", "is wrong, clock"],
    ["a script that does not exist", ".wiki/Library.md", "bun run wind", "bun run unwind", "package.json has no script unwind"],
    ["a name that the code does not have", ".wiki/Types.md", "`Hand.start`", "`Hans`", "`Hans` is wrong, the code has no such name"],
    ["a member of the wrong owner", ".wiki/Types.md", "`Hand.start`", "`Hand.read`", "Hand has no read"],
    ["a name that only a test has", ".wiki/Types.md", "`Hand.start`", "`createLongName()`", "only tests/clock.test.ts has it"],
    ["a name in the sidebar", ".wiki/_Sidebar.md", "[Home](Home)", "[Home](Home) `phantom`", "`phantom` is wrong"],
    ["a name of other software that no page has", "wiki.json", '"Item"', '"Item","fake"', "lists fake in external"],
    ["a section without code", ".wiki/Home.md", "<!-- code: none -->", "", "Home#licence names no code"],
    ["a marker for nothing", ".wiki/Home.md", "code: none", "code: src/none.ts", "the marker names src/none.ts"],
    ["a title that says another kind", ".wiki/Types.md", "| Name | Type | Default |", "| Method | Type | Default |", "has the title Method, and label is a property"],
    ["a table without a description", ".wiki/Library.md", "| Name | Type | Meaning |\n| --- | --- | --- |\n| `name` | `string` | The name. |\n| `zone` | `string`, optional | The zone. |\n| `size` | `\"big\" \\| \"small\"`, optional | The size. |", "| Name | Type |\n| --- | --- |\n| `name` | `string` |\n| `zone` | `string`, optional |\n| `size` | `\"big\" \\| \"small\"`, optional |", "has no column that says what each part is"],
    ["a longer chain of names", ".wiki/Types.md", "`Hand.start`", "`Hand.length.vanish()`", "the code has no vanish"],
    ["a link in HTML", ".wiki/Home.md", "Free for", "<a href='Gone'>Free</a> for", "the link Gone is wrong"],
    ["a wrong anchor in the README", "README.md", "See ", "[Up](README.md#absent) See ", "the link README.md#absent is wrong"],
    ["a link to no page", ".wiki/Home.md", "(Types)", "(Type)", "no such page"],
    ["a link to no section", ".wiki/Home.md", "Types#hand", "Types#hands", "no such section"],
    ["a wrong link in a title", ".wiki/Types.md", "## Time", "## [Time](Tim)", "no such page"],
    ["a wrong link in the README", "README.md", "wiki/Types#hand", "wiki/Types#arm", "no such section"],
    ["a link to no file", "README.md", "main/src/index.ts", "main/src/none.ts", "no such file"],
    ["an old version", ".wiki/Home.md", "the hand", "the hand of clock@1.1.0", "clock@1.1.0 is wrong, the version is 1.2.0"],
  ])("%s", (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect(listProblems(read()).join("\n")).toContain(problem);
  });

  test("a link with an encoded title, a query or a folder is right", () => {
    change("README.md", "See ", "[Index](./src/index.ts) [Folder](src) [Code](https://github.com/someone/clock/blob/main/src/index.ts?plain=1#L1) See ");
    change(".wiki/Home.md", "## Licence", "[Café](#caf%C3%A9)\n\n## Café\n\n<!-- code: none -->\n\n## Licence");
    expect(listProblems(read())).toEqual([]);
  });

  test.each([
    ["README.md", "README is the name of the project's own page"],
    ["sub/types.md", "Types is already the name of"],
  ])("a second page with the name of %s", (path, problem) => {
    write(`.wiki/${path}`, "This is another page.\n");
    expect(read).toThrow(problem);
  });

  test("a page with an ending in capitals", () => {
    write(".wiki/More.MD", "[Broken](Gone)\n");
    expect(listProblems(read()).join("\n")).toContain("More: the link Gone is wrong");
  });

  test("a clone of another wiki", () => {
    runGit(join(root, ".wiki"), "remote", "add", "origin", "git@github.com:other/clock.wiki.git");
    expect(read).toThrow("is a clone of other/clock.wiki");
  });

  test("a page that nothing can check", () => {
    write(".wiki/More.markdown", "");
    expect(listProblems(read()).join("\n")).toContain("The wiki has More.markdown");
  });

  test("a page outside the wiki", () => {
    write("docs/more.md", "");
    write("CHANGELOG.md", "");
    expect(listProblems(read())).toEqual(["docs/more.md belongs in the wiki, because nothing compares it with the code here"]);
  });
});

test("an option that the code reads itself is right, and ties its section to that code", () => {
  change("qml/time.js", "now + 40", 'now + find("--level=")');
  change(".wiki/Types.md", "`Hand.start`", "`Hand.start` and `--level=2`");
  expect(listProblems(read()).join("\n")).not.toContain("--level");
});

test("an example can be a file in a folder", () => {
  change(".wiki/Home.md", "the hand](Types#hand)", "the hand](Types#hand)\n\n1. Write `tools/build.ts`:\n\n\t```ts\n\texport const a = 1;\n\t```\n");
  change(".wiki/Types.md", "`Hand.start`", "`Hand.start`, `build.ts` and `tools/build.ts`");
  expect(listProblems(read()).join("\n")).not.toContain("build.ts");
});

test("a type that adds nothing to the type that it extends needs only its marker", () => {
  change("qml/qmldir", "Hand 1.0 Hand.qml\n", "Hand 1.0 Hand.qml\nWatch 1.0 Watch.qml\n");
  write("qml/Watch.qml", "import QtQuick 2.15\nText { text: \"12\" }\n");
  change(".wiki/Types.md", "## Time", "## Watch\n\n<!-- api: Watch -->\n\nShows the time.\n\n## Time");
  expect(listProblems(read())).toEqual([]);
});

test("a name that only a test has is right in a section about this test", () => {
  change(".wiki/Types.md", "`Hand.start`", "`createLongName()` of `tests/clock.test.ts`");
  expect(listProblems(read())).toEqual([]);
});

test.each(["`clock make`", "`bun run wind:all`", "`clock make --name <name>`"])("a sentence can name %s", (call) => {
  change(".wiki/Library.md", "bun run wind", `${call.slice(1, -1)}`);
  change(".wiki/Types.md", "`Hand.start`", call);
  expect(listProblems(read()).filter((problem) => problem.startsWith("Types"))).toEqual([]);
});

test("a sentence with an option needs the whole call", () => {
  change(".wiki/Types.md", "`Hand.start`", "`clock make --zone UTC`");
  expect(listProblems(read()).join("\n")).toContain("clock needs --name");
});

test("an example can use an attached type", async () => {
  change(".wiki/Types.md", "## Time", "```qml\nimport QtQuick 2.15\nimport QtQuick.Window 2.15\n\nItem { id: hand; property var place: hand.Window.window; property var ready: Loader.Ready }\n```\n\n## Time");
  expect((await checkExamplesOf(read())).problems).toEqual([]);
});

describe("a wrong example", () => {
  test.each<[string, FileName, string, string, string]>([
    ["TypeScript with a wrong field", ".wiki/Library.md", 'size: "big"', 'depth: "big"', "'depth' does not exist"],
    ["TypeScript with another name of the language", ".wiki/Library.md", '```ts\nimport { createClock }', '```typescript\nimport { makeClock }', "no exported member 'makeClock'"],
    ["JavaScript for QML", ".wiki/Types.md", "{ return Math", "{ { return Math", "Types#time, example 2"],
    ["TypeScript in a script for QML", ".wiki/Types.md", "round(now)", "round(now: int)", "Types#time, example 2"],
    ["a name in a handler that runs later", ".wiki/Types.md", "## Time", "```qml\nTimer { interval: 100; running: true; onTriggered: absent.fire() }\n```\n\n## Time", "absent is not defined"],
    ["a name in a function that nothing calls", ".wiki/Types.md", "Math.round(now)", "new MissingHttp()", "MissingHttp is not defined"],
    ["a name that a binding does not find", ".wiki/Types.md", "## Time", "```qml\nText { text: absent.name }\n```\n\n## Time", "absent is not defined"],
    ["an attached type that does not exist", ".wiki/Types.md", "## Time", "```qml\nItem { id: hand; property var place: hand.Windoo }\n```\n\n## Time", "Windoo is not defined"],
    ["a worker script that imports nothing", ".wiki/Types.md", "## Time", '```js\nimport { x } from "./none.mjs";\nWorkerScript.onMessage = x;\n```\n\n## Time', "imports none.mjs, and that file does not exist"],
    ["a worker script with a mistake", ".wiki/Types.md", "## Time", "```js\nWorkerScript.onMessage = (x => {\n```\n\n## Time", "SyntaxError"],
    ["JSON", ".wiki/Types.md", '```json\n{ "hand": 1', "~~~JSON\n{ hand: 1", "Types#time, example 1"],
    ["a language that nothing checks", ".wiki/Types.md", "```json", "```lua", "nothing can check lua"],
  ])("%s", async (_name, path, find, replace, problem) => {
    change(path, find, replace);
    if (replace.includes("~~~")) change(path, "1 }\n```", "1 }\n~~~");
    expect((await checkExamplesOf(read())).problems.join("\n")).toContain(problem);
  });

  test("is found when the repository has a correct file of the same name", async () => {
    write("tests/app/math.js", "function round(now) { return now; }\n");
    change("wiki.json", '"ignore"', '"examples":{"folders":{".":"tests/app"}},"ignore"');
    change(".wiki/Types.md", "{ return Math", "{ { return Math");
    write(".wiki/Types.md", `${readText(".wiki/Types.md")}\n\`\`\`qml\nItem {}\n\`\`\`\n`);
    expect((await checkExamplesOf(read())).problems.join("\n")).toContain("Types#time, example 2");
  });

  test("leaves no folder, and keeps the folders of others", async () => {
    write(".wiki-examples/keep.txt", "mine");
    await checkExamplesOf(read());
    expect(readText(".wiki-examples/keep.txt")).toBe("mine");
    expect(runGit(root, "status", "--porcelain", "--ignored")).not.toContain(".wiki-examples-");
  });
});

describe("write", () => {
  test("gives the tables, signatures and usage texts of the code, and keeps the descriptions", () => {
    change("qml/Hand.qml", "length: 80", "length: 81\n    property int depth: 3");
    change("src/index.ts", "clock.name.slice(0, LIMIT)", "clock.name.length + LIMIT");
    change("src/cli.ts", "[--zone <zone>]", "");
    expect(run("write").exitCode).toBe(0);
    expect(readText(".wiki/Types.md")).toContain("| `length` | `int` | `81` | The length. |");
    expect(readText(".wiki/Library.md")).toContain("createClock(clock: Clock): number");
    expect(readText(".wiki/Library.md")).toContain('createClock({ name: "Paris", size: "big" });');
    // Only a person can say what the new property does.
    expect(listProblems(read())).toEqual(["Types#hand: the table of Hand does not say what depth is"]);
  });

  test("keeps an example that follows the marker", () => {
    change(".wiki/Library.md", "```ts generated\ncreateClock(clock: Clock): string\n```\n\n", "");
    change(".wiki/Library.md", 'import { createClock } from "clock";\n\n', "");
    run("write");
    expect(readText(".wiki/Library.md")).toContain('```ts\ncreateClock({ name: "Paris", size: "big" });\n```');
  });

  test("puts a missing signature before an example", () => {
    change(".wiki/Library.md", "```ts generated\ncreateClock(clock: Clock): string\n```\n\n", "");
    run("write");
    expect(readText(".wiki/Library.md")).toBe(FILES[".wiki/Library.md"]);
  });
});

describe("the lock", () => {
  test("lets someone accept one section, and keeps the others", () => {
    change("qml/time.js", "40", "41");
    change("src/limit.ts", "24", "25");
    expect(run("accept")).toEqual({ exitCode: 1, output: "Name the sections that you read: Library#createclock, Types#time\n" });
    expect(run("accept", "Types#time").output).toContain("Accepted 1 section. 1 left.");
    expect(listKeys()).toEqual(["Library#createclock"]);
    expect(run("accept", "Types").output).toContain("Nothing to accept in Types");
    expect(run("accept", "Library")).toMatchObject({ exitCode: 0 });
    expect(run("check")).toMatchObject({ exitCode: 0 });
  }, 60_000);

  test("accepts no mistake and no change without a commit", () => {
    change(".wiki/Types.md", "The length.", "How long it is.");
    expect(run("accept", "Types").output).toContain("Commit the wiki first");
    change(".wiki/Types.md", "`80`", "`8`");
    commitWiki();
    expect(run("accept", "Types").output).toContain("the code has `80`");
    expect(listKeys()).toEqual(["Types#hand"]);
  }, 60_000);

  test("accepts nothing while an example is wrong, and the eval stops too", () => {
    change(".wiki/Types.md", '{ "hand": 1 }', "{ BAD }");
    commitWiki();
    expect(run("accept", "Types")).toMatchObject({ exitCode: 1 });
    expect(listKeys()).toEqual(["Types#time"]);
    expect(run("eval")).toMatchObject({ exitCode: 1 });
  }, 60_000);

  test("asks someone to read the sidebar and the settings of the check", () => {
    change(".wiki/_Sidebar.md", "[Home](Home)", "[Home](Home) for everyone");
    change("wiki.json", '"tests"', '"tests","tests/more"');
    write("tests/more/a.ts", "");
    expect(listKeys().toSorted()).toEqual(["_Sidebar", "wiki.json"]);
  });

  test("has no trouble with a page that has the name of a method", () => {
    write(".wiki/constructor.md", "<!-- code: src/limit.ts -->\n\nThe limit is 24.\n");
    expect(listPending(read())).toContainEqual(expect.objectContaining({ key: "constructor", kind: "new" }));
  });

  test("says how to repair a file that is cut off", () => {
    write(LOCK_FILE, readText(LOCK_FILE).slice(0, 12));
    expect(run("check").output).toContain("wiki.lock.json is damaged");
  });

  test("does not belong to a wiki without its commit", () => {
    const lock = JSON.parse(readText(LOCK_FILE));

    write(LOCK_FILE, JSON.stringify({ ...lock, wiki: "0".repeat(40) }));
    expect(run("accept").output).toContain("does not have it");
  }, 60_000);

  test("starts again from the lock of an older version", () => {
    write(LOCK_FILE, JSON.stringify({ wiki: "0", pages: { Home: "0" } }));
    expect(run("accept")).toMatchObject({ exitCode: 0 });
    expect(listKeys()).toEqual([]);
  });

  test("knows when a section is gone or new", () => {
    change(".wiki/Types.md", "## Time", "## Reading the time");
    expect(listPending(read()).map(({ key, kind }) => `${key} ${kind}`).toSorted()).toEqual(["Types#reading-the-time new", "Types#time gone"]);
  });
});

test("an unknown key in an entry of the settings is a mistake", () => {
  change("wiki.json", '"exports":"src/index.ts"', '"exports":"src/index.ts","typo":true');
  expect(read).toThrow("has an entry in api that is not right");
});

test("the eval finds every mistake that it makes", () => {
  const { project, code, api, ties } = read();
  const changes = evaluateCode(code, project.files, ties, (id) => matchPath(id, "tests"));
  const mistakes = evaluatePages(project, code, api);

  expect([...changes.unnoticed, ...mistakes.unnoticed]).toEqual([]);
  expect(changes.damaged).toBeGreaterThan(20);
  expect(mistakes.damaged).toBeGreaterThan(10);
});

test("a changed name in an import of many lines counts where the code uses it", () => {
  change("src/index.ts", "{ LIMIT }", "{\n  LIMIT,\n}");

  const { project, code, ties } = read();
  const { unnoticed } = evaluateCode(code, project.files, ties, (id) => matchPath(id, "tests"));

  expect(unnoticed.filter((place) => /^src\/index\.ts:[1-3] /.test(place))).toEqual([]);
});

test("a computer without Qt gets the names of the settings", () => {
  const { output, exitCode } = runWith({ QT5_PYTHON: undefined, QT5_BIN: join(root, "no-qt") }, "check");

  expect(exitCode).toBe(1);
  expect(output).toContain("Set QT5_BIN to the folder of its qmltestrunner, or QT5_PYTHON");
});

test("the eval fails when a project has no code to change", () => {
  change("wiki.json", '"tests"', '"tests","src","qml","package.json"');
  expect(existsSync(join(root, LOCK_FILE))).toBe(true);
  expect(run("eval").exitCode).toBe(1);
});
