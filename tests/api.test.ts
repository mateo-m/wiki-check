import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Entry, readApi } from "../src/api.js";
import { updatePages } from "../src/compare.js";
import { readPage } from "../src/pages.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-check-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const readFiles = (files: Readonly<Record<string, string>>, isQml = false) => {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);

  return readApi(root, Object.entries(files).map(([path, text]) => ({ path, text })), [isQml ? { qml: "." } : { exports: "index.ts" }]);
};

const show = ({ signature, members }: Entry) => signature ?? members.map((member) => [member.label, member.type, member.default].filter(Boolean).join(" ")).join("\n");
const showAll = (files: Readonly<Record<string, string>>, isQml = false) => Object.fromEntries(readFiles(files, isQml).entries.map((entry) => [entry.name, show(entry)]));

const CLOCK = "export class Clock { constructor(zone: string) {} start() {} }\nexport const zone = 1 as number;\n";

describe("a class whose value is not exported has no constructor", () => {
  test.each([
    'export type * from "./clock.js";',
    'export type { Clock, zone } from "./clock.js";',
    'export { type Clock, type zone } from "./clock.js";',
    'import type { Clock, zone } from "./clock.js";\nexport { Clock, zone };',
    'import { type Clock as Inner } from "./clock.js";\nexport { Inner as Clock };',
  ])("%s", (text) => {
    expect(showAll({ "index.ts": text, "clock.ts": CLOCK }).Clock).toBe("start `() => void`");
  });

  test.each(['export * from "./clock.js";', 'export { Clock } from "./clock.js";', 'export { Clock } from "./passed.js";'])("%s exports the value", (text) => {
    expect(showAll({ "index.ts": text, "clock.ts": CLOCK, "passed.ts": 'export * from "./clock.js";' }).Clock).toBe("new Clock(zone: string)\nstart `() => void`");
  });
});

test.each(["private constructor() {}", "protected constructor() {}"])("nobody can call a %s", (text) => {
  expect(showAll({ "index.ts": `export class Clock { ${text} static make() { return new Clock(); } }` }).Clock).toBe("Clock.make `() => Clock`");
});

test.each([
  ["() => number | undefined", "() => number | undefined"],
  ["(() => number) | undefined", "() => number"],
  ["string | undefined | number", "string | number"],
  ["{ c?: string | undefined; d: string | undefined }", "{ c?: string; d: string | undefined; }"],
])("an optional field of the type %s", (type, shown) => {
  expect(showAll({ "index.ts": `export type A = { b?: ${type} };` }).A).toBe(`b \`${shown}\`, optional`);
});

test("a constructor can take a function", () => {
  expect(showAll({ "index.ts": "export class Clock { constructor(run: (zone: string) => void) {} }" }).Clock).toBe("new Clock(run: (zone: string) => void)");
});

test("nobody can make an abstract class, but what extends it", () => {
  const { Base, Clock } = showAll({ "index.ts": "export abstract class Base { constructor(zone: string) {} name = 1; }\nexport class Clock extends Base {}" });

  expect(Base).toBe("name `number`");
  expect(Clock).toContain("new Clock(zone: string)");
});

test("a field with another default in each function", () => {
  const fields = (second: string) => showAll({ "index.ts": `export type Options = { readonly tries?: number };\nexport const a = ({ tries = 1 }: Options) => {};\nexport const b = ({ tries = ${second} }: Options) => {};` }).Options;

  expect(fields("5")).toBe("tries `number`, optional differs");
  expect(fields("1")).toBe("tries `number`, optional `1`");
});

test("a type under each name that the file gives it", () => {
  const found = showAll({ "index.ts": 'export type { Mode, Mode as State, Call as Use } from "./mode.js";', "mode.ts": 'export type Mode = "on" | "off";\nexport interface Call { (mode: Mode): void }' });

  expect(found.Mode).toBe('type Mode = "on" | "off";');
  expect(found.State).toBe('type State = "on" | "off";');
  expect(found.Use).toBe("interface Use { (mode: Mode): void }");
});

test.each([
  ["Hand 1.10 New.qml\nHand 1.9 Old.qml\n", "1"],
  ["Hand 2.0 New.qml\nHand 1.0 Old.qml\n", "1"],
  ["Hand 1.0 Old.qml\nHand 1.1 New.qml\n", "1"],
])("the newest version of a QML type in %j", (qmldir, value) => {
  const files = { qmldir, "New.qml": "import QtQuick 2.15\nItem { property int size: 1 }\n", "Old.qml": "import QtQuick 2.15\nItem { property int size: 2 }\n" };

  expect(showAll(files, true).Hand).toBe(`size \`int\` \`${value}\``);
});

const writePage = (code: string, text: string) => {
  const api = readFiles({ "index.ts": code });
  const project = { config: {}, pages: [readPage("Home", text)] } as unknown as Parameters<typeof updatePages>[0];
  const { problems, texts } = updatePages(project, api);

  return { problems, text: texts.get("Home") ?? "" };
};

const BOX = "export class Box { constructor(name: string); constructor(size: number); constructor(value: unknown) {} }";
const HEAD = "<!-- api: Box -->\n| Name | Description |\n| --- | --- |\n";

test("a table needs each constructor once", () => {
  const first = "| `new Box(name: string)` | A name. |\n";
  const second = "| `new Box(size: number)` | A size. |\n";

  expect(writePage(BOX, `${HEAD}${first}${second}`).problems).toEqual([]);
  expect(writePage(BOX, `${HEAD}${first}`).problems).toEqual(["Home: the table of Box has no new Box(size: number)"]);
  expect(writePage(BOX, `${HEAD}${first}${second}${second}`).problems).toEqual(["Home: the table of Box has `new Box(size: number)` more often than the code"]);
});

test("a table that a person wrote stays behind the marker of a function", () => {
  const table = "| Input | Result |\n| --- | --- |\n| clock | My own text |\n";
  const { problems, text } = writePage("export const pack = () => 1;", `<!-- api: pack -->\n${table}\nMore.\n`);

  expect(problems).toHaveLength(1);
  expect(text).toBe(`<!-- api: pack -->\n\`\`\`ts generated\npack(): number\n\`\`\`\n\n${table}\nMore.\n`);
  expect(writePage("export const pack = () => 1;", text).problems).toEqual([]);
});

test("a table has the type that a field really gets", () => {
  const { Result } = showAll({ "index.ts": "export interface Box<T> { data: T; list: readonly T[] }\nexport type Result = Box<number>;\n" });

  expect(Result).toContain("data `number`");
  expect(Result).toContain("list `readonly number[]`");
});

test("a field that can be null keeps it, and an optional one does not say undefined twice", () => {
  const { Clock } = showAll({ "index.ts": "export class Clock { value?: number | null; zone?: string | undefined; run?: (now?: number | undefined) => void }" });

  expect(Clock).toContain("value `number | null`, optional");
  expect(Clock).toContain("zone `string`, optional");
  expect(Clock).toContain("run `(now?: number) => void`, optional");
});
