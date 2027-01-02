import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { listPending, listProblems } from "../src/load.js";
import { LOCK_FILE } from "../src/lock.js";
import { runGit } from "../src/project.js";
import { FILES, acceptAll, change, listKeys, read, readText, root, run, useProject, write } from "./clock.js";

useProject();

describe("write", () => {
  test("gives the tables, signatures and usage texts of the code, and keeps the descriptions", () => {
    change("qml/Hand.qml", "length: 80", "length: 81\n    property int depth: 3");
    change("src/index.ts", "clock.name.slice(0, LIMIT)", "clock.name.length + LIMIT");
    change("src/cli.ts", "[--zone <zone>]", "");
    expect(run("write").exitCode).toBe(0);
    expect(readText("wiki/Types.md")).toContain("| `length` | `int` | `81` | The length. |");
    expect(readText("wiki/Library.md")).toContain("createClock(clock: Clock): number");
    expect(readText("wiki/Library.md")).toContain('createClock({ name: "Paris", size: "big" });');
    // Only a person can say what the new property does.
    expect(listProblems(read())).toEqual(["Types#hand: the table of Hand does not say what depth is"]);
  });

  test("keeps the words about a part that is gone, because they can belong to another name", () => {
    change("qml/Hand.qml", "property int length", "property int reach");
    run("write");
    expect(readText("wiki/Types.md")).toContain("| `length` | `int` | `80` | The length. |");
    expect(listProblems(read())).toEqual(["Types#hand: the table of Hand has `length`, and the code does not", "Types#hand: the table of Hand does not say what reach is"]);
  });

  test.each(['"a|b"', '"`"', '"``|`"', '"\\\\|"'])("gives a table that can be read again for the default %s", (value) => {
    change("qml/Hand.qml", "property string label", `property string label: ${value}`);
    run("write");
    expect(listProblems(read())).toEqual([]);

    const text = readText("wiki/Types.md");

    run("write");
    expect(readText("wiki/Types.md")).toBe(text);
  });

  test("keeps a column title with a sign of the table", () => {
    change("wiki/Types.md", "| Name | Meaning |", "| Name | Meaning \\| Use |");
    change("qml/time.js", "read(now)", "read(time)");
    run("write");

    const text = readText("wiki/Types.md");

    expect(text).toContain("| Name | Meaning \\| Use |");
    run("write");
    expect(readText("wiki/Types.md")).toBe(text);
  });

  test("keeps an example that follows the marker", () => {
    change("wiki/Library.md", "```ts generated\ncreateClock(clock: Clock): string\n```\n\n", "");
    change("wiki/Library.md", 'import { createClock } from "clock";\n\n', "");
    run("write");
    expect(readText("wiki/Library.md")).toContain('```ts\ncreateClock({ name: "Paris", size: "big" });\n```');
  });

  test("puts a missing signature before an example", () => {
    change("wiki/Library.md", "```ts generated\ncreateClock(clock: Clock): string\n```\n\n", "");
    run("write");
    expect(readText("wiki/Library.md")).toBe(FILES["wiki/Library.md"]);
  });
});

describe("the lock", () => {
  test("lets someone accept one section, and keeps the others", () => {
    change("qml/time.js", "40", "41");
    change("src/limit.ts", "24", "25");
    expect(run("accept")).toEqual({ exitCode: 1, output: "Name what you read: Library#createclock, Types#time\n" });
    expect(run("accept", "Types#time").output).toContain("Accepted 1 section. 1 left.");
    expect(listKeys()).toEqual(["Library#createclock"]);
    expect(run("accept", "Types").output).toContain("Nothing to accept in Types");
    expect(run("accept", "Library")).toMatchObject({ exitCode: 0 });
    expect(run("check")).toMatchObject({ exitCode: 0 });
  }, 60_000);

  test("accepts no mistake", () => {
    change("wiki/Types.md", "`80`", "`8`");
    expect(run("accept", "Types").output).toContain("the code has `80`");
    expect(listKeys()).toEqual(["Types#hand"]);
  }, 60_000);

  test("accepts nothing while an example is wrong, and the eval stops too", () => {
    change("wiki/Types.md", '{ "hand": 1 }', "{ BAD }");
    expect(run("accept", "Types")).toMatchObject({ exitCode: 1 });
    expect(listKeys()).toEqual(["Types#time"]);
    expect(run("eval")).toMatchObject({ exitCode: 1 });
  }, 60_000);

  test("accepts everything at once only in a project that has no lock file", () => {
    rmSync(join(root, LOCK_FILE));
    expect(run("accept")).toMatchObject({ exitCode: 0 });
    write(LOCK_FILE, JSON.stringify({ files: {}, sections: {} }));
    expect(run("accept")).toMatchObject({ exitCode: 1, output: expect.stringContaining("Name what you read: ") });
  }, 60_000);

  test("asks someone to read the sidebar and the settings of the check", () => {
    change("wiki/_Sidebar.md", "[Home](Home)", "[Home](Home) for everyone");
    change("wiki.json", '"tests"', '"tests","tests/more"');
    write("tests/more/a.ts", "");
    expect(listKeys().toSorted()).toEqual(["_Sidebar", "wiki.json"]);
    expect(run("check").output).toContain("- wiki.json has other settings");
  });

  test("asks someone to read a YAML file that holds itself", () => {
    write("loop.yml", "one: &all [*all]\n");
    expect(run("check").output).toContain("- loop.yml is a new file, and no section is about it");
  });

  test("has no trouble with a page that has the name of a method", () => {
    write("wiki/constructor.md", "<!-- code: src/limit.ts -->\n\nThe limit is 24.\n");
    expect(listPending(read())).toContainEqual(expect.objectContaining({ key: "constructor", state: "new" }));
  });

  test("says how to repair a file that is cut off", () => {
    write(LOCK_FILE, readText(LOCK_FILE).slice(0, 12));
    expect(run("check").output).toContain("wiki.lock.json is damaged");
  });

  test.each([{ sections: {} }, { files: {} }].map((lock) => JSON.stringify(lock)))("does not start again from a file with the form %s", (lock) => {
    write(LOCK_FILE, lock);
    for (const command of ["check", "accept"]) expect(run(command)).toMatchObject({ exitCode: 1, output: expect.stringContaining("wiki.lock.json is damaged") });
  });

  test("asks someone to read the settings that leave out themselves", () => {
    change("wiki.json", '"tests"', '"tests","wiki.json"');
    acceptAll();
    change("wiki.json", '"tests","wiki.json"', '"tests","wiki.json","src"');
    expect(listKeys()).toContain("wiki.json");
  });

  test.each<[string, Uint8Array, Uint8Array]>([
    ["a sign at the start that nobody sees", Buffer.from("a"), Buffer.from("\uFEFFa")],
    ["bytes that are no text", Buffer.from([0xff]), Buffer.from([0xfe])],
    ["bytes that look like the sign for a wrong one", Buffer.from("\uFFFD"), Buffer.from([0xff])],
  ])("asks someone to read a file again with %s", (_name, before, after) => {
    write("notes.txt", before);
    change("wiki/Home.md", "package.json, ", "package.json, notes.txt, ");
    acceptAll();
    expect(listKeys()).toEqual([]);
    write("notes.txt", after);
    expect(listKeys()).toEqual(["Home"]);
  });

  test("knows the line ends of a file that Git leaves as it is", () => {
    write(".gitattributes", "answer.dat -text\n");
    write("answer.dat", "HTTP/1.0 200 OK\n\n");
    write("notes.txt", "one\n");
    change("wiki/Home.md", "package.json, ", "package.json, .gitattributes, answer.dat, notes.txt, ");
    acceptAll();
    write("notes.txt", "one\r\n");
    expect(listKeys()).toEqual([]);
    write("answer.dat", "HTTP/1.0 200 OK\r\n\r\n");
    expect(listKeys()).toEqual(["Home"]);
  });

  test("does not start again when someone takes out all its sections", () => {
    change("qml/time.js", "40", "41");
    write(LOCK_FILE, JSON.stringify({ ...JSON.parse(readText(LOCK_FILE)), sections: {} }));
    expect(run("accept")).toMatchObject({ exitCode: 1, output: expect.stringContaining("Name what you read") });
  });

  test("knows a file of the project that has the name of a temporary one", () => {
    write(".wiki-check-clock.ts", "export const LOST = 1;\n");
    expect(listProblems(read())).toEqual([]);
    runGit(root, "add", ".wiki-check-clock.ts");
    expect(listProblems(read()).join("\n")).toContain("No section is about LOST in .wiki-check-clock.ts");
  });

  test.each<[string, string, string, string]>([
    ["another order of the parts", "src/limit.ts", "export const OTHER = 1;\nexport const LIMIT = 24;\n", "src/limit.ts has other imports, another order of its parts"],
    ["a new file without parts", "src/none/__init__.py", "", "src/none/__init__.py is a new file, and no section is about it"],
    ["a file with the name of a method", "constructor", "", "constructor is a new file"],
    ["settings of another program with the name of the settings of the check", "app/wiki.json", "{}", "app/wiki.json is a new file"],
  ])("asks someone to read a file with %s, and takes its name", (_name, path, text, line) => {
    change("src/limit.ts", "export const LIMIT = 24;\n", "export const LIMIT = 24;\nexport const OTHER = 1;\n");
    change("wiki/Home.md", "package.json, ", "package.json, src/limit.ts, ");
    acceptAll();
    write(path, text);
    expect(run("check").output).toContain(line);
    expect(listKeys()).toEqual([path]);
    expect(run("accept", path)).toMatchObject({ exitCode: 0 });
    expect(run("check")).toMatchObject({ exitCode: 0 });
  }, 60_000);

  test("asks someone to read a section with another picture", () => {
    write("wiki/clock.png", "1");
    change("wiki/Home.md", "## Licence", "![Clock](clock.png)\n\n## Licence");
    acceptAll();
    write("wiki/clock.png", "2");
    expect(listKeys()).toEqual(["Home"]);
  });

  test.each(["wiki/clock.png", "./wiki/clock.png", "https://raw.githubusercontent.com/someone/clock/main/wiki/clock.png", "https://github.com/someone/clock/blob/main/wiki/clock.png?raw=true", "https://github.com/someone/clock/wiki/clock.png"])("asks someone to read the README again with another picture at %s", (link) => {
    write("wiki/clock.png", "1");
    change("README.md", "See ", `![Clock](${link}) See `);
    acceptAll();
    expect(listProblems(read())).toEqual([]);
    write("wiki/clock.png", "2");
    expect(listKeys()).toEqual(["README#clock"]);
  });

  test("reads a lock that still names a commit of the wiki", () => {
    write("wiki.lock.json", JSON.stringify({ wiki: "5248984", ...JSON.parse(readText("wiki.lock.json")) }));
    expect(listKeys()).toEqual([]);
  });

  test("asks nobody to read a file next to the pages that no page shows", () => {
    write("wiki/clock.json", '{ "hands": 2 }');
    expect(listProblems(read())).toEqual([]);
    expect(listKeys()).toEqual([]);
  });

  test("does not say that a part is gone when only the section changed", () => {
    change("wiki/Home.md", "qml/qmldir", "qml/qmldir, src/limit.ts");
    acceptAll();
    change("wiki/Home.md", "qml/qmldir, src/limit.ts", "qml/qmldir");
    expect(run("check").output).toContain("it is no longer about LIMIT (src/limit.ts:1)");
  });

  test("knows when a section is gone or new", () => {
    change("wiki/Types.md", "## Time", "## Reading the time");
    expect(listPending(read()).map(({ key, state }) => `${key} ${state}`).toSorted()).toEqual(["Types#reading-the-time new", "Types#time gone"]);
  });
});

test("an unknown key in an entry of the settings is a mistake", () => {
  change("wiki.json", '"exports":"src/index.ts"', '"exports":"src/index.ts","typo":true');
  expect(read).toThrow("has an entry in api that is not right");
});
