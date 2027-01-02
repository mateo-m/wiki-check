import { describe, expect, test } from "bun:test";
import { symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { listProblems } from "../src/load.js";
import { readPage } from "../src/pages.js";
import { type FileName, acceptAll, change, listKeys, read, root, run, useProject, write } from "./clock.js";

useProject();

describe("a wrong page", () => {
  test.each<[string, FileName, string, string, string]>([
    ["an invented property", "wiki/Types.md", "| `tint`", "| `shade` | `int` | `0` | x |\n| `tint`", "has `shade`, and the code does not"],
    ["a wrong type", "wiki/Types.md", "`length` | `int`", "`length` | string", "the code has `int`"],
    ["a renamed column", "wiki/Types.md", "| Type | Default |", "| Format | Start |", "has no column Type"],
    ["a row without a description", "wiki/Types.md", "| The length. |", "| |", "does not say what length is"],
    ["a wrong signature", "wiki/Library.md", "createClock(clock: Clock): string", "createClock(name: string): string", "the block of createClock"],
    ["a wrong usage text", "wiki/Library.md", "       clock stop\n", "", "the usage text of clock"],
    ["an unknown option in a sentence", "wiki/Types.md", "`Hand.start`", "`--title`", "no command has the option --title"],
    ["a command that does not exist", "wiki/Types.md", "`Hand.start`", "`clock begin`", "`clock begin` is wrong"],
    ["an unknown option next to one that the code reads itself", "wiki/Types.md", "`Hand.start`", "`--levels=2`", "no command has the option --levels"],
    ["an unknown option in an example", "wiki/Library.md", "--name Paris", "--title Paris", "is wrong, clock"],
    ["a script that does not exist", "wiki/Library.md", "bun run wind", "bun run unwind", "package.json has no script unwind"],
    ["a name that the code does not have", "wiki/Types.md", "`Hand.start`", "`Hans`", "`Hans` is wrong, the code has no such name"],
    ["a member of the wrong owner", "wiki/Types.md", "`Hand.start`", "`Hand.read`", "Hand has no read"],
    ["a name that only a test has", "wiki/Types.md", "`Hand.start`", "`createLongName()`", "only tests/clock.test.ts has it"],
    ["a name in the sidebar", "wiki/_Sidebar.md", "[Home](Home)", "[Home](Home) `phantom`", "`phantom` is wrong"],
    ["a name of other software that no page has", "wiki.json", '"Item"', '"Item","fake"', "lists fake in external"],
    ["a section without code", "wiki/Home.md", "<!-- code: none -->", "", "Home#licence names no code"],
    ["a marker for nothing", "wiki/Home.md", "code: none", "code: src/none.ts", "the marker names src/none.ts"],
    ["a title that says another kind", "wiki/Types.md", "| Name | Type | Default |", "| Method | Type | Default |", "has the title Method, and label is a property"],
    ["a table without a description", "wiki/Library.md", "| Name | Type | Meaning |\n| --- | --- | --- |\n| `name` | `string` | The name. |\n| `zone` | `string`, optional | The zone. |\n| `size` | `\"big\" \\| \"small\"`, optional | The size. |", "| Name | Type |\n| --- | --- |\n| `name` | `string` |\n| `zone` | `string`, optional |\n| `size` | `\"big\" \\| \"small\"`, optional |", "has no column that says what each part is"],
    ["a longer chain of names", "wiki/Types.md", "`Hand.start`", "`Hand.length.vanish()`", "the code has no vanish"],
    ["a link in HTML", "wiki/Home.md", "Free for", "<a href='Gone'>Free</a> for", "the link Gone is wrong"],
    ["a wrong anchor in the README", "README.md", "See ", "[Up](README.md#absent) See ", "the link README.md#absent is wrong"],
    ["a link to no page", "wiki/Home.md", "(Types)", "(Type)", "no such page"],
    ["a link to no section", "wiki/Home.md", "Types#hand", "Types#hands", "no such section"],
    ["a wrong link in a title", "wiki/Types.md", "## Time", "## [Time](Tim)", "no such page"],
    ["a wrong link in the README", "README.md", "wiki/Types#hand", "wiki/Types#arm", "no such section"],
    ["a link to no file", "README.md", "main/src/index.ts", "main/src/none.ts", "no such file"],
    ["a link to a line that the file does not have", "README.md", "main/src/index.ts", "main/src/index.ts#L900", "the file ends at line 3"],
    ["a link to lines that the file does not have", "README.md", "main/src/index.ts", "main/src/index.ts#L2-L900", "the file ends at line 3"],
    ["a link from the wiki to no section of the README", "wiki/Home.md", "(Types)", "(https://github.com/someone/clock#nothing)", "no such section"],
    ["a link to no section of the README in its own tab", "wiki/Home.md", "(Types)", "(https://github.com/someone/clock/?tab=readme-ov-file#nothing)", "no such section"],
    ["a link to no section of the README on a branch", "wiki/Home.md", "(Types)", "(https://github.com/someone/clock/tree/main#nothing)", "no such section"],
    ["a link to lines in a wrong form", "README.md", "main/src/index.ts", "main/src/index.ts#L2-3", "a file has only lines, such as #L12"],
    ["a link to no file in the newest version", "README.md", "https://github.com/someone/clock/blob/main/src/index.ts", "http://www.GitHub.com/Someone/Clock/blob/HEAD/src/none.ts", "no such file"],
    ["a link to no page without https", "README.md", "https://github.com/someone/clock/wiki/Types#hand", "//github.com/someone/clock/wiki/Type", "no such page"],
    ["an address that only looks like the wiki", "README.md", "clock/wiki/Types#hand", "clock/wikis/Types", "no such page"],
    ["a link to an anchor in a comment", "wiki/Home.md", "## Licence", "[Own](#own) <!-- <a name=\"own\"></a> -->\n\n## Licence", "no such section"],
    ["an option before its subcommand", "wiki/Library.md", "clock make \\\n  --name Paris", "clock --name Paris make", "clock takes --name only after make"],
    ["an unknown subcommand of a script without run", "wiki/Library.md", "bun run wind", "bun wind:all nonsense", "clock does not know nonsense"],
    ["an unknown option of a script without run", "wiki/Library.md", "bun run wind", "pnpm wind --typo", "clock has no option --typo"],
    ["an attribute that only ends with id", "wiki/Home.md", "## Licence", '<span data-id="ghost">Hi</span> [Own](#ghost)\n\n## Licence', "no such section"],
    ["an id in the text of an attribute", "wiki/Home.md", "## Licence", "<div title='id=\"ghost\"'>Hi</div>\n\n[Own](#ghost)\n\n## Licence", "no such section"],
    ["a link to very many lines", "README.md", "main/src/index.ts", "main/src/index.ts#L1-L999999999", "the file ends at line 3"],
    ["a link to a line that no computer can count", "README.md", "main/src/index.ts", "main/src/index.ts#L9007199254740992", "the file ends at line 3"],
    ["a link to lines from a wrong end to the start", "README.md", "main/src/index.ts", "main/src/index.ts#L900-L2", "the file ends at line 3"],
    ["an unknown option of a script", "wiki/Library.md", "bun run wind", "bun run wind --typo", "clock has no option --typo"],
    ["an unknown option of the file that wiki.json starts", "wiki/Library.md", "bun run wind", "bun ./src/cli.ts stop --typo", "clock has no option --typo"],
    ["a link out of the wiki", "wiki/Home.md", "(Types)", "(../package.json)", "no such page"],
    ["an old version", "wiki/Home.md", "the hand", "the hand of clock@1.1.0", "clock@1.1.0 is wrong, the version is 1.2.0"],
  ])("%s", (_name, path, find, replace, problem) => {
    change(path, find, replace);
    expect(listProblems(read()).join("\n")).toContain(problem);
  });

  test("a link with an encoded title, a query or a folder is right", () => {
    change("README.md", "See ", "[Index](./src/index.ts) [Folder](src) [Code](https://github.com/someone/clock/blob/main/src/index.ts?plain=1#L1) See ");
    change("wiki/Home.md", "## Licence", "[Home](Home?plain=1) [Own](#own-place) <a name=\"own-place\"></a>\n\n[Café](#caf%C3%A9)\n\n## Café\n\n<!-- code: none -->\n\n## Licence");
    expect(listProblems(read())).toEqual([]);
  });

  test.each(["#start", "#readme", "?tab=readme-ov-file#start", "?tab=MIT-1-ov-file#readme", ""])("a link from the wiki to the first page of the repository with %p is right", (end) => {
    change("README.md", "See ", '<a name="start"></a> See ');
    change("wiki/Home.md", "(Types)", `(https://github.com/someone/clock${end})`);
    expect(listProblems(read())).toEqual([]);
  });

  test.each(["http://github.com/someone/clock", "https://www.github.com/Someone/Clock", "//github.com/someone/clock"])("a link that starts with %s is right", (address) => {
    change("README.md", "https://github.com/someone/clock/blob/main", `${address}/blob/HEAD`);
    change("README.md", "https://github.com/someone/clock", address);
    expect(listProblems(read())).toEqual([]);
  });

  test.each([
    ["README.md", "README is the name of the project's own page"],
    ["sub/types.md", "Types is already the name of"],
    ["Types#hand.md", "the name of a page cannot have a #"],
  ])("another page with the name %s", (path, problem) => {
    write(`wiki/${path}`, "This is another page.\n");
    expect(read).toThrow(problem);
  });

  test("a page with an ending in capitals", () => {
    write("wiki/More.MD", "[Broken](Gone)\n");
    expect(listProblems(read()).join("\n")).toContain("More: the link Gone is wrong");
  });

  test("a page that Git ignores is only on this computer", () => {
    write("wiki/.gitignore", "Draft.md\n");
    write("wiki/Draft.md", "[Broken](Gone)\n");
    change("wiki/Home.md", "(Types)", "(Draft)");
    expect(listProblems(read())).toEqual(["Home: the link Draft is wrong, no such page"]);
  });

  test("a project whose pages Git ignores", () => {
    write(".gitignore", "wiki/\n");
    expect(read).toThrow("There are no pages in ");
  });

  test.each([["the repository itself", "."], ["a folder outside the repository", ".."], ["a folder next to the repository", "../pages"]])("pages in %s", (_, folder) => {
    expect(run("check", "--wiki", folder)).toMatchObject({ exitCode: 1, output: expect.stringContaining("The pages must be in a folder inside the repository") });
  });

  test("the folder of the pages in another form", () => {
    symlinkSync(root, `${root}-link`);

    try {
      for (const folder of ["./wiki/", join(root, "wiki"), join(`${root}-link`, "wiki")]) expect(run("map", "Types", "--wiki", folder)).toMatchObject({ exitCode: 0 });
    } finally {
      unlinkSync(`${root}-link`);
    }
  });

  test("a folder whose name starts like the one of the pages", () => {
    write("wiki2/More.md", "");
    expect(listProblems(read())).toEqual(["wiki2/More.md belongs in the wiki, because nothing compares it with the code here"]);
  });

  test("a link to a line of a page", () => {
    change("README.md", "See ", "[Line](https://github.com/someone/clock/blob/main/wiki/Types.md#L2) See ");
    expect(listProblems(read())).toEqual([]);
    change("README.md", "Types.md#L2", "Types.md#L900");
    expect(listProblems(read()).join()).toContain("Types.md#L900 is wrong, the file ends at line 32");
  });

  test.each(["wiki/Types.md", "https://github.com/someone/clock/blob/main/wiki/Types.md"])("a link to a section of the page %s", (link) => {
    change("README.md", "https://github.com/someone/clock/wiki/Types", link);
    expect(listProblems(read())).toEqual([]);
    change("README.md", "#hand", "#absent");
    expect(listProblems(read()).join()).toContain("Types.md#absent is wrong, no such section");
  });

  test("a page that nothing can check", () => {
    write("wiki/More.markdown", "");
    expect(listProblems(read()).join("\n")).toContain("The wiki has More.markdown");
  });

  test("a page outside the wiki", () => {
    write("docs/more.md", "");
    write("CHANGELOG.md", "");
    expect(listProblems(read())).toEqual(["docs/more.md belongs in the wiki, because nothing compares it with the code here"]);
  });
});

test("the name of a file says nothing about the parts in it, and a link to a line does", () => {
  write("src/other.ts", "export const OTHER = 3;\n");
  change("wiki/Types.md", "`Hand.start`", "`src/other.ts`");
  expect(listProblems(read())).toEqual(["No section is about OTHER in src/other.ts. Add <!-- also code: src/other.ts --> to one, or add the file to ignore in wiki.json."]);
  change("wiki/Types.md", "`src/other.ts`", "[this](https://github.com/someone/clock/blob/main/src/other.ts#L1)");
  expect(listProblems(read())).toEqual([]);
  acceptAll();
  write("src/other.ts", "export const OTHER = 4;\n");
  expect(listKeys()).toEqual(["Types#hand"]);
});

test("a script that starts another program has options that nothing compares", () => {
  change("package.json", '"wind:all"', '"turn":"node turn.js","wind:all"');
  change("wiki/Library.md", "bun run wind", "bun run turn --fast");

  const loaded = read();

  expect(listProblems(loaded)).toEqual([]);
  expect(loaded.ties.free.get("Library#the-command")).toEqual(["bun run turn --fast"]);
  expect(run("map", "Library#the-command").output).toContain("not compared with the code: `bun run turn --fast`");
});

test("a program can have its own --version", () => {
  change("src/cli.ts", "clock stop", "clock stop [--version <x.y.z>]");
  run("write");
  change("wiki/Library.md", "bun run wind", "clock stop --version");
  expect(listProblems(read()).join("\n")).toContain("clock needs a value after --version");
});

test("an option that the code reads itself is right, and ties its section to that code", () => {
  change("qml/time.js", "now + 40", 'now + find("--level=")');
  change("wiki/Types.md", "`Hand.start`", "`Hand.start` and `--level=2`");
  expect(listProblems(read()).join("\n")).not.toContain("--level");
});

test("an example can be a file in a folder", () => {
  change("wiki/Home.md", "the hand](Types#hand)", "the hand](Types#hand)\n\n1. Write `tools/build.ts`:\n\n\t```ts\n\texport const a = 1;\n\t```\n");
  change("wiki/Types.md", "`Hand.start`", "`Hand.start`, `build.ts` and `tools/build.ts`");
  expect(listProblems(read()).join("\n")).not.toContain("build.ts");
});

test.each([
  "Text <!-- code: a -->\n",
  "## Title <!-- code: a -->\n",
  "- item\n\n  <!-- code: a -->\n",
  "> <!-- code: a -->\n",
  "<div><!-- code: a --></div>\n",
  "<!-- code: a --> <!-- also code: b -->\n",
  "<!-- code: a --> text\n",
  "<!-- Code: a -->\n",
  "<!-- codes: a -->\n",
  "<!-- code : a -->\n",
  "<!-- code: -->\n",
  "<!-- api Options -->\n",
  "<!-- also-code: a -->\n",
  "<!-- also cdoe: a -->\n",
  "<!-- also_code: a -->\n",
  "<!-- alsocode: a -->\n",
  "<!-- cod: a -->\n",
  "<!-- code = a -->\n",
  "<!-- also code a, b -->\n",
  "<!-- code: a\n",
  "<!-- xode: main.ts#rate -->\n",
  "<!-- xode: src/main.ts, src/limit.ts -->\n",
  "<!-- aode: none -->\n",
])("no marker is skipped: %j", (text) => {
  expect(() => readPage("Home", text)).toThrow("is not a marker");
});

test.each(["<!-- code: none, a -->\n", "<!-- code: none -->\n\n<!-- also code: a -->\n", "<!-- also code: none -->\n"])("none stands alone: %j", (text) => {
  expect(() => readPage("Home", text)).toThrow("none");
});

test.each(["<!-- Code sample for the docs -->\n", "<!-- TODO: write more -->\n", "<!-- note: the code is old -->\n", "<!-- codename one -->\n", "<!-- mode: dark -->\n", "<!-- node: 20 -->\n", "<!-- node: runs on 20.1 or later -->\n"])("a comment is no marker: %j", (text) => {
  expect(readPage("Home", text).sections[0]?.marks).toBe(null);
});

test("a script that makes the package uses no file that wiki.json ignores", () => {
  change("package.json", '"wind:all"', '"build":"bun run bundle","bundle":"bun tools/build.ts --config settings.json","try":"bun tools/try.ts","wind:all"');
  for (const path of ["tools/build.ts", "tools/try.ts"]) write(path, "export {};\n");
  write("settings.json", "{}\n");
  change("wiki.json", '"tests"', '"tests","tools","settings.json"');

  const problems = listProblems(read()).filter((problem) => problem.includes("to make what users get"));

  expect(problems).toEqual([expect.stringContaining("wiki.json ignores tools/build.ts, and the script bundle"), expect.stringContaining("wiki.json ignores settings.json, and the script bundle")]);
});

describe("a script that makes the package", () => {
  const listFor = (build: string) => {
    change("package.json", '"wind:all"', `"build":${JSON.stringify(build)},"bundle":"bun tools/build.ts","bun":"bun tools/try.ts","wind:all"`);
    for (const path of ["tools/build.ts", "tools/try.ts"]) write(path, "export {};\n");
    change("wiki.json", '"tests"', '"tests","tools"');

    return listProblems(read()).flatMap((problem) => /ignores (\S+), .* to make what users get/.exec(problem)?.[1] ?? []);
  };

  test.each([
    'bun "tools/build.ts"',
    "bun 'tools/build.ts'",
    "bun ./tools/build.ts&&echo ok",
    "echo ok;bun ./tools/build.ts",
    "CI=1 bun tools/build.ts",
    "bun run bundle",
    'bun run "bundle"',
    "bun bundle&&echo ok",
    "npm run bundle -- --fast",
    "tsc --plugin=tools/build.ts",
    'concurrently "bun run bundle" "echo ok"',
  ])("uses a file in %s", (build) => {
    expect(listFor(build)).toEqual(["tools/build.ts"]);
  });

  test.each(["bun main.ts --mode bundle", "bun main.ts bundle", "echo bundle", "bun test"])("uses none in %s", (build) => {
    expect(listFor(build)).toEqual([]);
  });
});

describe("the version in the name of a release", () => {
  const findWrong = (version: string, name: string) => {
    change("package.json", '"1.2.0"', JSON.stringify(version));
    change("wiki/Types.md", "A `Hand` is", `Get ${name} now. A \`Hand\` is`);

    return listProblems(read()).flatMap((problem) => /: (\S+) is wrong, the version/.exec(problem)?.[1] ?? []);
  };

  test.each([["1.2.0", "clock-1.2.0.tgz"], ["1.2.0", "clock@v1.2.0."], ["1.2.0", "clock-1.2.0-linux-x64.zip"], ["1.2.0-rc.1", "clock-1.2.0-rc.1.tgz"], ["1.2.0-rc.1+5", "clock-1.2.0-rc.1+5.zip"]])("%s fits %s", (version, name) => {
    expect(findWrong(version, name)).toEqual([]);
  });

  test.each([
    ["1.2.0", "clock-1.2.0-rc.1.tgz", "clock-1.2.0-rc.1"],
    ["1.2.0", "clock-1.2.01.zip", "clock-1.2.01"],
    ["1.2.0", "clock-1.2.0+5.zip", "clock-1.2.0+5"],
    ["1.2.0-rc.1", "clock-1.2.0.tgz", "clock-1.2.0"],
    ["1.2.0-rc.1", "clock-1.2.0-rc.10.tar.gz", "clock-1.2.0-rc.10"],
  ])("%s does not fit %s", (version, name, wrong) => {
    expect(findWrong(version, name)).toEqual([wrong]);
  });
});

test("a marker in code is only text", () => {
  expect(readPage("Home", "`<!-- code: a -->`\n\n```html\n<!-- codes: a -->\n```\n").sections[0]?.marks).toBe(null);
});

test("a type that adds nothing to the type that it extends needs only its marker", () => {
  change("qml/qmldir", "Hand 1.0 Hand.qml\n", "Hand 1.0 Hand.qml\nWatch 1.0 Watch.qml\n");
  write("qml/Watch.qml", "import QtQuick 2.15\nText { text: \"12\" }\n");
  change("wiki/Types.md", "## Time", "## Watch\n\n<!-- api: Watch -->\n\nShows the time.\n\n## Time");
  expect(listProblems(read())).toEqual([]);
});

test("a name that only a test has is right in a section about this test", () => {
  change("wiki/Types.md", "`Hand.start`", "`createLongName()` of `tests/clock.test.ts`");
  expect(listProblems(read())).toEqual([]);
});

test.each(["/", "0", "."])("a text without a letter, such as %s, says nothing about a part that the section does not name", (text) => {
  change("src/index.ts", "slice(0, LIMIT)", `slice(0, LIMIT) + ${JSON.stringify(text)}`);
  change("wiki/Types.md", "## Time", `## Paths\n\nIt has \`${text}\` between its parts.\n\n## Time`);
  expect(listProblems(read()).join("\n")).toContain("Types#paths names no code");
});

test.each(["`clock make`", "`bun run wind:all`", "`clock make --name <name>`"])("a sentence can name %s", (call) => {
  change("wiki/Library.md", "bun run wind", `${call.slice(1, -1)}`);
  change("wiki/Types.md", "`Hand.start`", call);
  expect(listProblems(read()).filter((problem) => problem.startsWith("Types"))).toEqual([]);
});

test("a sentence with an option needs the whole call", () => {
  change("wiki/Types.md", "`Hand.start`", "`clock make --zone UTC`");
  expect(listProblems(read()).join("\n")).toContain("clock needs --name");
});
