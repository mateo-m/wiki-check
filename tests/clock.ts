import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkExamples } from "../src/examples.js";
import { listPending, load } from "../src/load.js";
import { createEntries, writeLock } from "../src/lock.js";
import { runGit } from "../src/project.js";

export const FILES = {
  "package.json": JSON.stringify({
    ...{ name: "clock", version: "1.2.0", type: "module", exports: "./src/index.ts", scripts: { wind: "bun src/cli.ts stop", "wind:all": "bun src/cli.ts" } },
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

export type FileName = keyof typeof FILES;

const CLI = join(import.meta.dir, "../src/cli.ts");
const template = mkdtempSync(join(tmpdir(), "wiki-check-"));

export let root: string;

export const write = (path: string, text: string | Uint8Array, folder = root) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};

export const readText = (path: string) => readFileSync(join(root, path), "utf8");

export const change = (path: FileName, find: string, replace: string) => {
  const text = readText(path);

  expect(text).toContain(find);
  write(path, text.replace(find, () => replace));
};

export const read = () => load(root, join(root, ".wiki"));
export const checkExamplesOf = ({ project, api }: ReturnType<typeof read>) => checkExamples(project, api);
export const listKeys = () => listPending(read()).map(({ key }) => key);

export const commitWiki = (folder = root) => {
  const wiki = join(folder, ".wiki");

  runGit(wiki, "add", "--all");
  runGit(wiki, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "Change", "--allow-empty");
};

export const acceptAll = (folder = root) => {
  const { project, code, ties } = load(folder, join(folder, ".wiki"));

  writeLock(folder, { wiki: runGit(project.wikiFolder, "rev-parse", "HEAD"), ...createEntries(project, code, ties) });
};

export const run = (...args: string[]) => runWith({}, ...args);

export const runWith = (env: Record<string, string | undefined>, ...args: string[]) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["bun", CLI, ...args], { cwd: root, env: { ...process.env, ...env } });

  return { output: `${stdout}${stderr}`, exitCode };
};

/** Gives each test of a file its own copy of the project. */
export const useProject = () => {
  // Most tests start Git, Qt or the command line, and a busy computer needs more than the 5 seconds of Bun for that.
  setDefaultTimeout(30_000);

  beforeAll(() => {
    for (const [path, text] of Object.entries({ ...FILES, ".gitignore": ".wiki/\n" })) write(path, text, template);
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
};
