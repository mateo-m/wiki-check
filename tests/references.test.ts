import { describe, expect, test } from "bun:test";

import { createReferences } from "../src/references.js";
import { readCode } from "../src/symbols.js";

/** The parts that one part uses, in the order of their names. */
const listUsed = (files: Readonly<Record<string, string>>, id: string) => {
  const code = readCode(Object.entries(files).map(([path, text]) => ({ path, text })));
  const symbol = code.flatMap(({ symbols }) => symbols).find((other) => other.id === id);

  expect(symbol).toBeDefined();

  return symbol ? createReferences(code).list(symbol).map((other) => other.id).sort() : [];
};

describe("a script", () => {
  const LIB = "export const map = 1;\nexport const limit = 2;\nexport default function make() {}\nexport class Clock { start() {} }\n";
  const listIn = (text: string, id = "a.ts#run") => listUsed({ "lib.ts": LIB, "other.ts": "export const limit = 3;\nexport const map = 4;\n", "a.ts": text }, id);

  test.each<[string, string, readonly string[]]>([
    ["an import", 'import { limit } from "./lib.js";\nconst run = () => limit;', ["lib.ts#limit"]],
    ["an import with another name", 'import { limit as most } from "./lib.js";\nconst run = () => most;', ["lib.ts#limit"]],
    ["the import of everything", 'import * as lib from "./lib.js";\nconst run = () => lib.map;', ["lib.ts#map"]],
    ["a name that comes out of everything", 'import * as lib from "./lib.js";\nconst run = () => { const { map } = lib; return map; };', ["lib.ts#map"]],
    ["the default import", 'import create from "./lib.js";\nconst run = () => create();', ["lib.ts#make"]],
    ["a file that it loads", 'const run = async () => (await import("./lib.js")).limit;', ["lib.ts#limit"]],
    ["a value from a file that it loads", 'const run = async () => { const lib = await import("./lib.js"); return lib.limit; };', ["lib.ts#limit"]],
    ["a type from a file", 'type run = import("./lib.js").Clock;', ["lib.ts#Clock"]],
    ["a name that it gives to others", 'export { limit as run } from "./lib.js";', ["lib.ts#limit"]],
    ["a short key", 'import { map } from "./lib.js";\nconst run = { map };', ["lib.ts#map"]],
    ["a name of its own file", "const map = 1;\nconst run = () => map;", ["a.ts#map"]],
    ["one of several names of its own file", "const { first, map } = read();\nconst run = () => map;", ["a.ts#{ first, map }"]],
    ["a name that only an inner function hides", 'import { map } from "./lib.js";\nconst run = () => { const inner = (map: number) => map; return inner(map); };', ["lib.ts#map"]],
  ])("uses %s", (_name, text, used) => {
    expect(listIn(text)).toEqual([...used]);
  });

  test.each<[string, string]>([
    ["a member of another value", 'import { map, limit } from "./lib.js";\nconst run = (list: number[]) => list.map(String);'],
    ["a key", 'import { map } from "./lib.js";\nconst run = { map: 1 };'],
    ["a parameter", 'import { map } from "./lib.js";\nconst run = (map: number) => map;'],
    ["a variable in a function", 'import { map } from "./lib.js";\nconst run = () => { const map = 1; return map; };'],
    ["a variable of a loop", 'import { map } from "./lib.js";\nconst run = () => { for (const map of [1]) console.log(map); };'],
    ["a name without an import", 'import { limit } from "./lib.js";\nconst run = () => map;'],
  ])("does not use %s", (_name, text) => {
    expect(listIn(text)).toEqual([]);
  });

  test("a class uses its members, and a name alone does not", () => {
    expect(listIn("class Clock { stop() {} }\nconst run = () => stop();")).toEqual([]);
    expect(listIn("class Clock { stop() {} }\nconst run = (clock: Clock) => clock.stop();")).toEqual(["a.ts#Clock", "a.ts#Clock.stop"]);
  });
});

describe("a QML file", () => {
  const FILES = {
    "Base.qml": "import QtQuick 2.15\nItem { property int level }\n",
    "Request.qml": "import QtQuick 2.15\nBase { property string app; property int timeout; function send() {} }\n",
    "release.js": ".pragma library\nfunction parse(text) { return text; }\n",
  };
  const listIn = (body: string, id: string) => listUsed({ ...FILES, "Loader.qml": `import QtQuick 2.15\nimport "release.js" as Release\nItem {\n  id: root\n  property string app\n${body}\n}\n` }, `Loader.qml#${id}`);

  test.each<[string, string, string, readonly string[]]>([
    ["the property that it sets", "Request { id: request; app: root.app }", "request.app", ["Loader.qml#app", "Request.qml#app"]],
    ["a member of an object with a name", "Request { id: request }\nfunction go() { request.send(); }", "go", ["Loader.qml#request", "Request.qml#send"]],
    ["a member of the type behind the type", "Request { id: request }\nfunction go() { request.level = 1; }", "go", ["Base.qml#level", "Loader.qml#request"]],
    ["a script", "function go() { Release.parse(app); }", "go", ["Loader.qml#app", "release.js", "release.js#parse"]],
    ["the type of an object", "property var all: Request { }", "all", ["Request.qml"]],
    ["the file of a loader", 'property string file: "Request.qml"', "file", ["Request.qml"]],
    ["a member of a value without a known type", "function go(value) { value.timeout = 1; }\nRequest { }", "go", ["Request.qml#timeout"]],
  ])("uses %s", (_name, body, id, used) => {
    expect(listIn(body, id)).toEqual([...used]);
  });

  test("a property with the same name as one of another type does not use it", () => {
    expect(listIn("Request { id: request }", "app")).toEqual([]);
  });

  test("a group uses the same as its members with a full name", () => {
    const body = "property int gap\nItem { id: row; anchors { leftMargin: root.gap } }\nItem { id: line; anchors.leftMargin: root.gap }";

    expect(listIn(body, "row.anchors.leftMargin")).toEqual(["Loader.qml#gap"]);
    expect(listIn(body, "line.anchors.leftMargin")).toEqual(["Loader.qml#gap"]);
  });
});

describe("a Python file", () => {
  const FILES = { "clock/__init__.py": "", "clock/limits.py": "def most():\n    return 1\n\ndef least():\n    return 0\n" };
  const listIn = (text: string) => listUsed({ ...FILES, "clock/main.py": text }, "clock/main.py#run");

  test.each<[string, string, readonly string[]]>([
    ["an import", "from .limits import most\n\ndef run():\n    return most()\n", ["clock/limits.py#most"]],
    ["an import with another name", "from clock.limits import most as limit\n\ndef run():\n    return limit()\n", ["clock/limits.py#most"]],
    ["a member of a file", "from . import limits\n\ndef run():\n    return limits.least()\n", ["clock/limits.py#least"]],
    ["a member of a file with its full name", "import clock.limits\n\ndef run():\n    return clock.limits.least()\n", ["clock/limits.py#least"]],
    ["a name from everything", "from .limits import *\n\ndef run():\n    return most()\n", ["clock/limits.py#most"]],
    ["an import inside the function", "def run():\n    from . import limits\n    return limits.least()\n", ["clock/limits.py#least"]],
    ["a name that an if gives", "import sys\nif sys.platform == 'win32':\n    def lock():\n        return 1\nelse:\n    def lock():\n        return 2\n\ndef run():\n    return lock()\n", ["clock/main.py#{lock}"]],
    ["an import that can fail", "try:\n    from .limits import most\nexcept ImportError:\n    from .limits import least as most\n\ndef run():\n    return most()\n", ["clock/limits.py#most", "clock/main.py#{most}"]],
    ["one of several names", "start, stop = 1, 2\n\ndef run():\n    return stop\n", ["clock/main.py#{start, stop}"]],
  ])("uses %s", (_name, text, used) => {
    expect(listIn(text)).toEqual([...used]);
  });

  test("an import that can fail uses both of its files", () => {
    const text = "try:\n    from .limits import most\nexcept ImportError:\n    from .limits import least as most\n";

    expect(listUsed({ ...FILES, "clock/main.py": text }, "clock/main.py#{most}")).toEqual(["clock/limits.py#least", "clock/limits.py#most"]);
  });

  test.each<[string, string]>([
    ["a member of another value", "from .limits import most\n\ndef run(value):\n    return value.most\n"],
    ["a parameter", "from .limits import most\n\ndef run(most):\n    return most\n"],
    ["a name of a match", "from .limits import most\n\ndef run(value):\n    match value:\n        case [most, *_]:\n            return most\n"],
    ["a variable", "from .limits import most\n\ndef run():\n    most = 2\n    return [most for other in range(most)]\n"],
  ])("does not use %s", (_name, text) => {
    expect(listIn(text)).toEqual([]);
  });
});
