import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import ts from "typescript";

import type { Api } from "./api.js";
import { CLOSED_TYPES, addNameChecks, addScriptCheck, getTypeName } from "./names.js";
import type { Example, Page } from "./pages.js";
import { type Project, TEMPORARY_FOLDER } from "./project.js";
import { parseQml } from "./qml.js";
import { findPython } from "./symbols.js";
import { isShell } from "./ties.js";
import { tokenize } from "./tokens.js";

type Located = Example & { readonly page: string; readonly place: string };

export type ExampleReport = { readonly problems: readonly string[]; readonly checked: number; readonly unchecked: readonly string[] };

const TEST = `import QtQuick 2.15
import QtTest 1.15

TestCase {
    id: examples

    property var opened: []

    // The test writes one line for each mistake.
    function explain(component) { return component.errorString().trim().split("\\n").join(" | "); }

    name: "examples"
    when: windowShown

    function test_example_data() { return FILES; }

    function test_example(data) {
        var component = Qt.createComponent(data.file);

        if (component.status !== Component.Ready) fail("EXAMPLE " + data.tag + ": " + explain(component));

        var object = component.createObject(examples);

        if (!object) fail("EXAMPLE " + data.tag + ": " + explain(component));
        opened.push(object);
        if (data.isWorker) tryVerify(function () { return object.isChecked; }, 5000, "EXAMPLE " + data.tag + ": the worker script did not run to its end");
        else wait(20);
    }

    // A late answer can reach an example that is gone, and that is no mistake in it.
    function cleanupTestCase() {
        console.log("EXAMPLES END");
        opened.forEach(function (object) { object.destroy(); });
    }
}
`;

const isWhole = (code: string) => /^\s*(?:\/\/[^\n]*\n|\/\*[^]*?\*\/|\s)*(?:import|\.pragma|\.import)\b/.test(code);

const completeQml = (code: string, header: string) => {
  // An example can show only its imports, and a QML file needs an item.
  if (!code.includes("{")) return `import QtQuick 2.15\n${code}Item {}\n`;

  return isWhole(code) ? code : `${header}\n${code}`;
};

/** A type such as `Component` takes no new properties, and an example can show only its imports. */
export const canInsertAtRoot = (code: string) => {
  const { root } = parseQml(code);

  return root !== null && !CLOSED_TYPES.has(getTypeName(root.type));
};

/** Puts code behind the open bracket of the root object, and not behind one in a comment or an import. */
export const insertAtRoot = (code: string, more: string) => {
  const { root } = parseQml(code);

  return root ? `${code.slice(0, root.open)}${more}${code.slice(root.open)}` : code;
};

/** Gives the root object the values that a reader would bring, on its first line, so the lines of the example stay the same. */
const addValues = (code: string, values: Readonly<Record<string, string>>, used: Set<string>) => {
  const words = new Set(tokenize(code).tokens.map(({ text }) => text));
  const names = Object.keys(values).filter((name) => words.has(name) && !new RegExp(`\\bproperty\\s+\\w+\\s+${name}\\b`).test(code));

  for (const name of names) used.add(name);

  return insertAtRoot(code, names.map((name) => ` property var ${name}: ${values[name]};`).join(""));
};

const PARSERS: Readonly<Record<string, (code: string) => unknown>> = {
  json: JSON.parse,
  jsonc: (code) => {
    const { error } = ts.parseConfigFileTextToJson("example.json", code);

    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, " "));
  },
  yaml: Bun.YAML.parse,
  yml: Bun.YAML.parse,
  toml: Bun.TOML.parse,
  python: (code) => {
    const { success, stderr } = Bun.spawnSync([findPython(), "-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], { stdin: Buffer.from(code) });

    if (!success) throw new Error(stderr.toString().trim().split("\n").at(-1));
  },
};

const parseExample = ({ place, language, code }: Located): readonly string[] => {
  try {
    if (Object.hasOwn(PARSERS, language)) PARSERS[language]?.(code);

    return [];
  } catch (error) {
    return [`${place}: ${error instanceof Error ? error.message : error}`];
  }
};

/** Lets the examples import the package by its name, from its sources, so nobody has to build it first. */
const findOwnModules = ({ root, files }: Project) => {
  const text = files.find(({ path }) => path === "package.json")?.text;
  const { name, exports = {} } = text ? (JSON.parse(text) as { name?: string; exports?: Readonly<Record<string, string | { types?: string; default?: string }>> | string }) : {};
  const entries = typeof exports === "string" ? [[".", exports] as const] : Object.entries(exports);

  return Object.fromEntries(
    entries.flatMap(([path, target]) => {
      const built = typeof target === "string" ? target : (target.types ?? target.default);
      const inside = built?.replace(/^\.\/(?:[^/]+\/)?/, "").replace(/(?:\.d)?\.[cm]?[jt]s$/, "");
      const source = files.find((file) => file.path === `src/${inside}.ts`);

      return name && source ? [[`${name}${path.slice(1)}`, [join(root, source.path)]]] : [];
    }),
  );
};

/** Puts the examples of a page in one folder under the names that the page gives them, so they can import each other. */
const checkTypes = (examples: readonly Located[], folder: string, project: Project) => {
  const files = new Map<string, Located>();
  const whole = new Map<string, string>();

  for (const [index, example] of examples.entries()) {
    const named = join(folder, "ts", example.page, example.file ?? `example-${index}.${example.language}`);
    const file = (files.has(named.replaceAll("\\", "/")) || !named.startsWith(join(folder, "ts", example.page)) ? join(folder, "ts", `${example.page}-${index}`, basename(named)) : named).replaceAll("\\", "/");
    const isPart = !isWhole(example.code) && !ts.isExternalModule(ts.createSourceFile(file, example.code, ts.ScriptTarget.ESNext));

    mkdirSync(dirname(file), { recursive: true });

    if (!isPart) whole.set(example.page, example.code);
    // A part goes on where the last whole example of its page ends.
    writeFileSync(file, isPart ? `${whole.get(example.page) ?? "export {};"}\n{\n${example.code}}\n` : example.code);
    files.set(file, example);
  }

  const program = ts.createProgram([...files.keys()], {
    ...{ noEmit: true, strict: true, skipLibCheck: true, types: ["bun"], paths: findOwnModules(project), allowJs: true, checkJs: true, noUncheckedSideEffectImports: true, jsx: ts.JsxEmit.Preserve },
    ...{ target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
  });

  return ts.getPreEmitDiagnostics(program).flatMap(({ file, messageText }) => {
    const example = files.get(file?.fileName ?? "");

    return example ? [`${example.place}: ${ts.flattenDiagnosticMessageText(messageText, " ")}`] : [];
  });
};

/** `QT5_PYTHON` is a Python with the PyQt5 wheel, for a computer without the Qt 5.15 tools. `QT5_BIN` is the folder of those tools. */
const findRunner = () => {
  const { QT5_PYTHON: python, QT5_BIN: tools = "/usr/lib/qt5/bin" } = process.env;

  const program = python || join(tools, "qmltestrunner");

  if (!Bun.which(program)) throw new Error(`The QML examples need Qt 5.15, and ${program} does not exist. Set QT5_BIN to the folder of its qmltestrunner, or QT5_PYTHON to a Python that has the PyQt5 package.`);

  return python ? [program, join(import.meta.dir, "../tools/qmltestrunner.py")] : [program];
};

const toUrl = (path: string) => `file:///${path.replaceAll("\\", "/").replace(/^\//, "")}`;

/** Opens each example in Qt. Examples with a file name share a folder, so they can use each other. */
/** An example without a name gets one of these, and its lines can have moved. */
const GENERATED = /^Example\d+\./;

/** The mistakes that Qt gives for one example, without the temporary folder. */
const explain = (message: string) => {
  const mistakes = message.replace(/' returned FALSE\. \(\)$/, "").split(" | ").map((text) =>
    text.trim().replace(/^file:\S*\/([^/\s]+?):(\d+)(?::-?\d+)? /, (_all, file: string, line: string) => (GENERATED.test(file) ? "" : `${file}, line ${line}: `)),
  );
  // Qt gives the reason on a line of its own.
  const reasons = mistakes.filter((text) => !/\bfile:\S+ unavailable$/.test(text));

  return reasons.length > 0 ? reasons : mistakes;
};

const checkQml = async (examples: readonly Located[], folder: string, { root, config }: Project, api: Api): Promise<readonly string[]> => {
  const external = Object.values(config.external ?? {}).flat();
  const { header = "import QtQuick 2.15", folders = {}, standIns, values = {} } = config.examples ?? {};
  const tests: { tag: string; file: string; isWorker: boolean }[] = [];
  const places = new Map<string, string>();
  const prepared = new Set<string>();
  const used = new Set<string>();
  const usedValues = new Set<string>();

  for (const [index, { page, language, code, file, place }] of examples.entries()) {
    const isScript = language !== "qml";
    const ending = isScript ? (/^\s*(?:import|export)\b/m.test(code) ? "mjs" : "js") : "qml";
    const name = file ? basename(file) : `Example${index}.${ending}`;
    let own = join(folder, "qml", page);

    if (used.has(join(own, name))) own = join(folder, "qml", `${page}-${index}`);
    used.add(join(own, name));

    // A second copy would write the file of the repository over the example of the page.
    if (!prepared.has(own)) for (const [target, source] of Object.entries(folders)) cpSync(join(root, source), join(own, target), { recursive: true });
    prepared.add(own);
    mkdirSync(own, { recursive: true });
    places.set(toUrl(join(own, name)), place);

    const opened = isScript ? `Opened${index}.qml` : name;
    const isWorker = isScript && /\bWorkerScript\b/.test(code);

    if (isWorker) {
      // Another example can use the worker, and it must not get the answer of the check.
      const checked = `Checked${index}.${ending}`;

      places.set(toUrl(join(own, checked)), place);
      writeFileSync(join(own, name), code);
      writeFileSync(join(own, checked), addScriptCheck(code, place, external, "worker"));
      writeFileSync(join(own, opened), `import QtQuick 2.15\nItem { id: page; property bool isChecked: false; WorkerScript { source: "${checked}"; onMessage: if (messageObject.wikiCheck) page.isChecked = true } }\n`);
    } else if (isScript) {
      writeFileSync(join(own, name), addScriptCheck(code, place, external, ending === "mjs" ? "module" : "script"));
      writeFileSync(join(own, opened), `import QtQuick 2.15\nimport "${name}" as Example\nItem { Component.onCompleted: Example.wikiCheck() }\n`);
    } else writeFileSync(join(own, name), addValues(addNameChecks(completeQml(code, header), place, api, external), values, usedValues));
    tests.push({ tag: place, file: toUrl(join(own, opened)), isWorker });
  }

  const unused = Object.keys(values).filter((name) => !usedValues.has(name)).map((name) => `wiki.json lists ${name} in examples.values, and no example needs it`);
  const testFolder = join(folder, "tests");

  mkdirSync(testFolder);
  writeFileSync(join(testFolder, "tst_examples.qml"), TEST.replace("FILES", () => JSON.stringify(tests)));

  // The offscreen platform has no OpenGL on a Linux computer without a display.
  const env = { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software", QT_LOGGING_RULES: "qt.qpa.*=false" };
  const run = Bun.spawn([...findRunner(), ...(standIns ? ["-import", join(root, standIns)] : []), "-input", testFolder], { cwd: dirname(testFolder), env, stdio: ["ignore", "pipe", "pipe"] });
  const [output, errors, exitCode] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  const all = `${output}\n${errors}`.split(/\r?\n/);
  const end = all.findIndex((line) => line.includes("EXAMPLES END"));
  const lines = end < 0 ? all : all.slice(0, end);
  const problems = lines.flatMap((line) => {
    // Qt reports the mistakes of a worker script outside the test.
    const [, script = "", mistake] = /^(file:\S+?):\d+(?::\d+)?: (\w*Error: .+)$/.exec(line) ?? [];
    const worker = places.get(script);

    if (worker && mistake) return [`${worker}: ${mistake}`];

    const [, absent] = /Could not open module (file:\S+)/.exec(line) ?? [];

    if (absent) return [`An example of ${basename(dirname(absent))} imports ${basename(absent)}, and that file does not exist`];

    const [, place, message] = /EXAMPLE (.+?): (.+)/.exec(line) ?? [];

    if (place && message) return explain(message).map((mistake) => `${place}: ${mistake}`);

    const [, tag, source = "", warning] = /^QWARN\s*:\s*\S*?test_example\((.+?)\) (?:(file:\S+?):\d+(?::\d+)?: )?(.*(?:Error:|Unable to assign|Cannot |is not a function|depends on non-NOTIFYable|was not initialized).*)$/.exec(line) ?? [];

    // A timer of one example can go off while the next one runs.
    return tag && warning ? [`${places.get(source) ?? tag}: ${warning}`] : [];
  });
  const passed = Number(/(\d+) passed/.exec(output)?.[1] ?? 0);

  // Two tests of Qt itself run before and after the examples.
  if (problems.length > 0 || (exitCode === 0 && passed >= tests.length + 2)) return [...unused, ...new Set(problems)];

  return [`The QML examples did not run:\n${output}${errors}`];
};

const NAMES = new Map([["typescript", "ts"], ["javascript", "js"], ["mjs", "js"], ["py", "python"]]);

export const checkExamples = async (project: Project, api: Api): Promise<ExampleReport> => {
  const { config, pages, files } = project;
  const examples = pages.flatMap((page: Page) =>
    page.sections.flatMap(({ key, examples: own }) => own.map((example, index): Located => ({ ...example, language: NAMES.get(example.language) ?? example.language, page: page.name, place: `${key}, example ${index + 1}` }))),
  );
  const isQml = files.some(({ path }) => path.endsWith(".qml"));
  const select = (...languages: string[]) => examples.filter(({ language }) => languages.includes(language));
  const parsed = select(...Object.keys(PARSERS));
  const typed = select("ts", "tsx", "jsx", ...(isQml ? [] : ["js"]));
  const opened = select("qml", ...(isQml ? ["js"] : []));
  const known = new Set([...parsed, ...typed, ...opened, ...examples.filter(({ language }) => isShell(language))]);
  const others = examples.filter((example) => !known.has(example));
  const allowed = new Set(["text", ...(config.examples?.unchecked ?? [])]);
  const problems = others.filter(({ language }) => !allowed.has(language)).map(({ place, language }) => `${place}: ${language ? `nothing can check ${language}. Add it to examples.unchecked in wiki.json` : "the example has no language"}`);

  for (const language of config.examples?.unchecked ?? []) if (!others.some((example) => example.language === language)) problems.push(`wiki.json lists ${language} in examples.unchecked, and no page has it`);
  problems.push(...parsed.flatMap(parseExample));

  if (typed.length + opened.length > 0) {
    // The examples are inside the repository, so they find its packages.
    const folder = mkdtempSync(join(project.root, TEMPORARY_FOLDER));

    try {
      if (typed.length > 0) problems.push(...checkTypes(typed, folder, project));
      if (opened.length > 0) problems.push(...(await checkQml(opened, folder, project, api)));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  return { problems, checked: known.size, unchecked: others.filter(({ language }) => language !== "text").map(({ place }) => place) };
};
