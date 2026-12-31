import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkLock, compareProject } from "../src/compare.js";
import { LOCK_FILE, hashPage, readProject, runGit } from "../src/config.js";
import { checkExamples } from "../src/examples.js";

const FILES = {
  "package.json": JSON.stringify({
    ...{ name: "clock", type: "module", exports: "./src/index.ts" },
    repository: { url: "git+ssh://git@github.com/someone/clock.git" },
  }),
  "wiki.json": JSON.stringify({
    pages: { README: ["src/*"], Home: ["src/*"], Types: ["qml/*"] },
    code: ["src/*", "qml/*"],
    surface: [
      { qml: "qml" },
      { script: "qml/time.js" },
      { exports: "src/index.ts" },
      { command: ["bun", "src/cli.ts"], title: "The command" },
    ],
    internal: ["Hand.turns"],
    inherited: ["Hand.opacity"],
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
    function start() { var length = 2; }
    Item { property int inside: 3 }
}
`,
  "qml/time.js": ".pragma library\nfunction read(now) { return now; }\n",
  "src/index.ts": `export type Clock = { readonly name: string; readonly zone?: string | undefined; readonly labels?: Readonly<Record<string, string>> };
export const createClock = (clock: Clock) => clock.name;
export const folder: string = "qml";
`,
  "src/cli.ts": 'console.log("Usage: clock make --name <name> [--zone <zone>]");\n',
  "README.md": `# clock

See [the types](https://github.com/someone/clock/wiki/Types#hand) and [the code](https://github.com/someone/clock/blob/main/src/index.ts).

## createClock

\`\`\`ts
import { createClock, folder } from "clock";

createClock({ name: folder });
\`\`\`

| Field | Type | Meaning |
| --- | --- | --- |
| \`name\` | \`string\` | The name. |
| \`zone\` | \`string\`, optional | The zone. |
| \`labels\` | \`Record<string, string>\`, optional | The labels. |

## The command

\`\`\`sh
bunx clock make \\
  --name Paris
\`\`\`

| Option | Meaning |
| --- | --- |
| \`--name <name>\` | The name. |
| \`--zone <zone>\` | The zone. |
`,
  ".wiki/Home.md": "[Types](Types) and [the hand](Types#hand)\n",
  ".wiki/_Sidebar.md": "[Home](Home)\n",
  ".wiki/Types.md": `## Hand

| Property | Type | Default | Meaning |
| --- | --- | --- | --- |
| \`label\` | \`string\` | \`""\` | The text. |
| \`length\` | \`int\` | \`80\` | The length. |
| \`tint\` | \`color\` | \`"black"\` | The color. |
| \`opacity\` | \`real\` | \`1\` | From \`Item\`. |
| \`moving\` | \`bool\`, read-only | \`false\` | Whether it moves. |

\`start()\` starts it, and \`stopped()\` tells when it stops. \`read(now)\` is in \`time.js\`.

\`\`\`json
{ "hand": 1 }
\`\`\`
`,
};

type FileName = keyof typeof FILES;

let root: string;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const change = (path: FileName, find: string, replace: string) => {
  expect(FILES[path]).toContain(find);
  write(path, FILES[path].replace(find, () => replace));
};

const read = () => readProject(root, join(root, ".wiki"));

const compare = () => compareProject(read());

const commitWiki = () => {
  const wiki = join(root, ".wiki");

  runGit(wiki, "add", "Home.md", "Types.md", "_Sidebar.md");
  runGit(wiki, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "Change", "--allow-empty");
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-check-"));
  for (const [path, text] of Object.entries(FILES)) write(path, text);
  runGit(root, "init", "-q");
  runGit(join(root, ".wiki"), "init", "-q");
  // The commits of a test must not wait for the signing key of the person who runs it.
  runGit(join(root, ".wiki"), "config", "commit.gpgsign", "false");
  write(".gitignore", ".wiki/\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("pages that fit the code have no problem", async () => {
  expect(compare()).toEqual([]);
  expect(await checkExamples(read())).toEqual([]);
});

describe("a change of the code without the pages", () => {
  test.each<[string, FileName, string, string, string]>([
    ["a new property", "qml/Hand.qml", "signal stopped()", "signal stopped()\n    property int width2", "does not describe width2"],
    ["a new signal", "qml/Hand.qml", "signal stopped()", "signal stopped()\n    signal begun()", "does not describe begun"],
    ["a new function", "qml/Hand.qml", "signal stopped()", "signal stopped()\n    function halt() {}", "does not describe halt"],
    ["a removed property", "qml/Hand.qml", "property string label", "", "label does not exist"],
    ["another default", "qml/Hand.qml", "length: 80", "length: 81", "has the default 80, and the code has 81"],
    ["a default for an empty value", "qml/Hand.qml", "string label", 'string label: "x"', 'has the default "", and the code has "x"'],
    ["another type", "qml/Hand.qml", "property int length", "property real length", "has the type int, and the code has real"],
    ["a property that is not read-only", "qml/Hand.qml", "readonly property bool", "property bool", "moving is not read-only"],
    ["a property that is read-only", "qml/Hand.qml", "property string label", "readonly property string label", "label is read-only"],
    ["a new type", "qml/qmldir", "Hand 1.0 Hand.qml\n", "Hand 1.0 Hand.qml\nDial 1.0 Hand.qml\n", "the title Dial"],
    ["a new function in a script", "qml/time.js", "function read", "function write() {}\nfunction read", "No page mentions write"],
    ["a new field", "src/index.ts", "{ readonly name", "{ readonly size: number; readonly name", "does not describe size"],
    ["a field that is required", "src/index.ts", "zone?:", "zone:", "zone is required"],
    ["a field of another type", "src/index.ts", "name: string", "name: string[]", "has the type string, and the code has string[]"],
    ["a new export", "src/index.ts", "export const folder", "export const files = 1;\nexport const folder", "No page mentions files"],
    ["a new option", "src/cli.ts", "[--zone", "[--size <n>] [--zone", "does not describe --size"],
    ["a removed option", "src/cli.ts", " [--zone <zone>]", "", "--zone <zone> does not exist"],
    ["a removed hidden name", "qml/Hand.qml", "property int turns: 0", "", "wiki.json hides Hand.turns"],
  ])("%s", (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect(compare().join("\n")).toContain(problem);
  });

  test("a file that no page describes", () => {
    change("wiki.json", '"code":["src/*"', '"code":["*.ts","src/*"');
    write("tool.ts", "");
    expect(compare()).toEqual(["No page in wiki.json describes tool.ts"]);
  });
});

describe("a wrong page", () => {
  test.each<[string, FileName, string, string, string]>([
    ["an invented property", ".wiki/Types.md", "| `tint`", "| `shade` | `int` | `0` | x |\n| `tint`", "shade does not exist"],
    ["a link to no page", ".wiki/Home.md", "(Types)", "(Type)", "no such page"],
    ["a link to no section", ".wiki/Home.md", "Types#hand", "Types#hands", "no such section"],
    ["a wrong link in the README", "README.md", "wiki/Types#hand", "wiki/Types#arm", "no such section"],
    ["a link to no file", "README.md", "main/src/index.ts", "main/src/none.ts", "no such file"],
    ["an option that does not exist", "README.md", "--name Paris", "--title Paris", "no option --title"],
  ])("%s", (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect(compare().join("\n")).toContain(problem);
  });

  test("a page that wiki.json does not list", () => {
    write(".wiki/New.md", "");
    expect(compare()).toEqual(["wiki.json does not list the page New"]);
  });

  test("another Markdown file in the repository", () => {
    write("docs/more.md", "");
    expect(compare()).toEqual(["docs/more.md belongs in the wiki"]);
  });
});

describe("a wrong example", () => {
  test.each<[string, FileName, string, string, string]>([
    ["TypeScript with a wrong field", "README.md", "{ name: folder }", "{ title: folder }", "'title' does not exist"],
    ["TypeScript with a wrong import", "README.md", "createClock, folder", "makeClock, folder", "no exported member 'makeClock'"],
    ["JSON", ".wiki/Types.md", '"hand": 1', "hand: 1", "Types, example at line 13"],
  ])("%s", async (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect((await checkExamples(read())).join("\n")).toContain(problem);
  });
});

describe("the lock", () => {
  const passAll = () => {
    const project = read();

    commitWiki();
    write(
      LOCK_FILE,
      JSON.stringify({
        wiki: runGit(project.wikiFolder, "rev-parse", "HEAD"),
        pages: Object.fromEntries(project.pages.map((page) => [page.name, hashPage(project, page)])),
      }),
    );
  };

  test("fits right after an eval", () => {
    passAll();
    expect(checkLock(read())).toEqual([]);
  });

  test("names only the pages of the code that changed", () => {
    passAll();
    change("qml/Hand.qml", "var length = 2", "var length = 3");
    expect(compare()).toEqual([]);
    expect(checkLock(read())).toEqual(["Types or its code changed after the last eval. Run wiki-check eval."]);
  });

  test("does not fit another commit of the wiki", () => {
    passAll();
    change(".wiki/Home.md", "the hand", "one hand");
    expect(checkLock(read())).toEqual([
      "Home or its code changed after the last eval. Run wiki-check eval.",
      "The wiki has changes without a commit",
    ]);
    commitWiki();
    expect(checkLock(read())).toEqual([
      "Home or its code changed after the last eval. Run wiki-check eval.",
      "The wiki is not at the commit of the last eval. Run wiki-check eval.",
    ]);
  });
});
