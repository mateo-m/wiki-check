import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { runGit } from "../src/project.js";
import { type FileName, change, checkExamplesOf, read, readText, root, runWith, useProject, write } from "./clock.js";

useProject();

test("handlers, inner functions and a worker that answers", async () => {
  const examples = [
    "```qml\nMouseArea { signal wound(int turns); onClicked: wound(mouse.x); onWheel: wheel.accepted = true; onWound: console.log(turns); Keys.onPressed: event.accepted = true }\n```",
    "```qml\nItem { function go(list) { var total = 0; for (const item of list) { var last = item; total += last; } return [total, last].map(value => ({ value })); } }\n```",
    "Save this as `worker.js`:\n\n```js\nWorkerScript.onMessage = (message) => WorkerScript.sendMessage({ answer: double(message.value) });\nfunction double(value) { return value * 2; }\n```",
    '```qml\nItem { id: page; property int answer; WorkerScript { source: "worker.js"; onMessage: page.answer = messageObject.answer; Component.onCompleted: sendMessage({ value: 1 }) } }\n```',
  ];

  change(".wiki/Types.md", "## Time", `${examples.join("\n\n")}\n\n## Time`);
  expect((await checkExamplesOf(read())).problems).toEqual([]);
});

test("a handler gets the names of its own signal", async () => {
  const code = `Item {
  MouseArea { id: area; signal turned(int steps) }
  Connections { target: area; onClicked: console.log(mouse.x); onTurned: console.log(steps) }
  MouseArea { onPressed: (event) => console.log(event.x) }
}`;

  change(".wiki/Types.md", "## Time", `\`\`\`qml\n${code}\n\`\`\`\n\n## Time`);
  expect((await checkExamplesOf(read())).problems).toEqual([]);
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
    ["a name in a group", ".wiki/Types.md", "## Time", "```qml\nItem { anchors { left: enabled ? parent.left : missing.left } }\n```\n\n## Time", "missing is not defined"],
    ["a name in a group inside another one", ".wiki/Types.md", "## Time", "```qml\nItem { Rectangle { border { color: false ? absent : 'red' } } }\n```\n\n## Time", "absent is not defined"],
    ["an attached type that does not exist", ".wiki/Types.md", "## Time", "```qml\nItem { id: hand; property var place: hand.Windoo }\n```\n\n## Time", "Windoo is not defined"],
    ["a name of an inner function", ".wiki/Types.md", "## Time", "```qml\nItem { function go() { function nested(missing) { return missing; } return missing.fire(nested); } }\n```\n\n## Time", "missing is not defined"],
    ["a name that only another signal gives", ".wiki/Types.md", "## Time", "```qml\nTimer { onTriggered: mouse.never() }\n```\n\n## Time", "mouse is not defined"],
    ["a name of another signal of the same type", ".wiki/Types.md", "## Time", "```qml\nMouseArea { onWheel: console.log(mouse.x) }\n```\n\n## Time", "mouse is not defined"],
    ["a class that an inner class extends", ".wiki/Types.md", "## Time", "```qml\nItem { function go() { class Child extends NoBase {} return Child; } }\n```\n\n## Time", "NoBase is not defined"],
    ["a name of a signal in a function", ".wiki/Types.md", "## Time", "```qml\nMouseArea { onClicked: () => console.log(mouse.x) }\n```\n\n## Time", "mouse is not defined"],
    ["a name of another signal of a target", ".wiki/Types.md", "## Time", "```qml\nItem { MouseArea { id: area } Connections { target: area; onClicked: console.log(wheel.x) } }\n```\n\n## Time", "wheel is not defined"],
    ["a name behind a comment with a bracket", ".wiki/Types.md", "## Time", "```qml\n// Such as Item {\nItem { width: absent.width }\n```\n\n## Time", "absent is not defined"],
    ["a name in a function of a worker script", ".wiki/Types.md", "## Time", "```js\nWorkerScript.onMessage = (message) => delayed(message);\nfunction delayed() { return missingWorkerName; }\n```\n\n## Time", "missingWorkerName is not defined"],
    ["a file that TypeScript only loads", ".wiki/Library.md", 'import { createClock } from "clock";', 'import "./missing-module.js";\nimport { createClock } from "clock";', "missing-module.js"],
    ["a worker script that imports nothing", ".wiki/Types.md", "## Time", '```js\nimport { x } from "./none.mjs";\nWorkerScript.onMessage = x;\n```\n\n## Time', "imports none.mjs, and that file does not exist"],
    ["a worker script with a mistake", ".wiki/Types.md", "## Time", "```js\nWorkerScript.onMessage = (x => {\n```\n\n## Time", "SyntaxError"],
    ["JSON", ".wiki/Types.md", '```json\n{ "hand": 1', "~~~JSON\n{ hand: 1", "Types#time, example 1"],
    ["a language that nothing checks", ".wiki/Types.md", "```json", "```lua", "nothing can check lua"],
  ])("%s", async (_name, path, find, replace, problem) => {
    change(path, find, replace);
    if (replace.includes("~~~")) change(path, "1 }\n```", "1 }\n~~~");
    expect((await checkExamplesOf(read())).problems.join("\n")).toContain(problem);
    // A worker that stops gives no answer, and the check waits for one.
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

test("a computer without Qt gets the names of the settings", () => {
  const { output, exitCode } = runWith({ QT5_PYTHON: undefined, QT5_BIN: join(root, "no-qt") }, "check");

  expect(exitCode).toBe(1);
  expect(output).toContain("Set QT5_BIN to the folder of its qmltestrunner, or QT5_PYTHON");
});

test("the reason of Qt is in the message, and the temporary folder is not", async () => {
  change(".wiki/Types.md", "function round(now)", "function round(now: int)");

  const { problems } = await checkExamplesOf(read());

  expect(problems).toEqual([expect.stringMatching(/^Types#time, example 2: math\.js, line 3: Type annotations are not permitted/)]);
});

test("an example without a value that its type needs is a mistake of this example", async () => {
  change(".wiki/Types.md", "## Time", '```qml\nimport "clock"\n\nHand {}\n```\n\n## Time');
  change("wiki.json", '"ignore"', '"examples":{"folders":{"clock":"qml"}},"ignore"');
  change("qml/Hand.qml", "property string label", "required property string label");

  expect((await checkExamplesOf(read())).problems).toEqual(["Types#hand, example 1: Required property label was not initialized"]);
});
