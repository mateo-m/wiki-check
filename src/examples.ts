import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";

import type { Project } from "./config.js";
import type { Example, Page } from "./markdown.js";

type Located = Example & { readonly page: Page };

const TEST = `import QtQuick 2.15
import QtTest 1.15

TestCase {
    name: "examples"

    function test_example_data() { return FILES; }

    function test_example(data) {
        var component = Qt.createComponent(data.file);

        if (component.status !== Component.Ready) fail("EXAMPLE " + data.tag + ": " + component.errorString());
    }
}
`;

const describe = ({ page, line }: Located) => `${page.name}, example at line ${line}`;

const isWhole = (code: string) => /^\s*(?:\/\/.*\n|\s)*(?:import|\.pragma)\b/.test(code);

const completeQml = (code: string, header: string) => {
  // An example can show only its imports, and a QML file needs an item.
  if (!code.includes("{")) return `${header}\n${code}Item {}\n`;

  return isWhole(code) ? code : `${header}\n${code}`;
};

const checkJson = (example: Located) => {
  try {
    JSON.parse(example.code);

    return [];
  } catch (error) {
    return [`${describe(example)}: ${error instanceof Error ? error.message : error}`];
  }
};

const readMessage = ({ messageText }: ts.Diagnostic) => ts.flattenDiagnosticMessageText(messageText, " ");

/** JavaScript for QML can start with lines such as `.pragma library`, which TypeScript does not know. */
const hideDirectives = (code: string) => code.replace(/^[ \t]*\.(?:pragma|import)\b/gm, "//$&");

/** An example without imports is a part of a file, so only its syntax counts. */
const checkSyntax = (example: Located) =>
  (ts.transpileModule(hideDirectives(example.code), { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).diagnostics ?? []).map(
    (diagnostic) => `${describe(example)}: ${readMessage(diagnostic)}`,
  );

const checkTypes = (examples: readonly Located[], folder: string) => {
  const files = new Map<string, Located>();

  for (const [index, example] of examples.entries()) {
    const file = join(folder, `example-${index}.ts`).replaceAll("\\", "/");

    writeFileSync(file, example.code);
    files.set(file, example);
  }

  const program = ts.createProgram([...files.keys()], {
    ...{ noEmit: true, strict: true, skipLibCheck: true, types: ["bun"] },
    ...{ target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
  });

  return ts.getPreEmitDiagnostics(program).flatMap((diagnostic) => {
    const example = files.get(diagnostic.file?.fileName ?? "");

    return example ? [`${describe(example)}: ${readMessage(diagnostic)}`] : [];
  });
};

/** `QT5_PYTHON` is a Python with the PyQt5 wheel, for a computer without the Qt 5.15 tools. `QT5_BIN` is the folder of those tools. */
const findRunner = () => {
  const { QT5_PYTHON: python, QT5_BIN: tools = "/usr/lib/qt5/bin" } = process.env;

  return python ? [python, join(import.meta.dir, "../tools/qmltestrunner.py")] : [join(tools, "qmltestrunner")];
};

/** Opens each example in Qt. Examples with a file name share a folder, so they can use each other. */
const checkQml = async (examples: readonly Located[], folder: string, { root, config }: Project) => {
  if (!config.qml) return ["wiki.json has no qml, and the pages have QML examples"];

  const { header, folders, standIns } = config.qml;
  const tests: { tag: string; file: string }[] = [];
  const names = new Set<string>();

  for (const [index, example] of examples.entries()) {
    const name = example.file ? basename(example.file) : `Example${index}.qml`;
    let place = join(folder, "qml", example.page.name);

    if (names.has(join(place, name))) place = join(folder, "qml", `${example.page.name}-${index}`);
    names.add(join(place, name));

    for (const [target, source] of Object.entries(folders)) cpSync(join(root, source), join(place, target), { recursive: true });
    mkdirSync(place, { recursive: true });
    writeFileSync(join(place, name), completeQml(example.code, header));
    tests.push({ tag: describe(example), file: `file:///${join(place, name).replaceAll("\\", "/").replace(/^\//, "")}` });
  }

  const testFolder = join(folder, "tests");

  mkdirSync(testFolder);
  writeFileSync(join(testFolder, "tst_examples.qml"), TEST.replace("FILES", JSON.stringify(tests)));

  const imports = standIns ? ["-import", join(root, standIns)] : [];
  // The offscreen platform has no OpenGL on a Linux computer without a display.
  const run = Bun.spawn([...findRunner(), ...imports, "-input", testFolder], { cwd: root, env: { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }, stdio: ["ignore", "pipe", "pipe"] });
  const [output, errors, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);

  if (code === 0 && /[1-9]\d* passed/.test(output)) return [];

  const problems = [...output.matchAll(/EXAMPLE (.+?): (?:file:\S+\/)?(.+)/g)].map(([, place, message]) => `${place}: ${message}`);

  return problems.length > 0 ? problems : [`The QML examples did not run:\n${output}${errors}`];
};

export const checkExamples = async (project: Project) => {
  const examples = project.pages.flatMap((page) => page.examples.map((example) => ({ ...example, page })));
  // The examples are inside the repository, so they find its packages.
  const folder = join(project.root, ".wiki-examples");
  const select = (...languages: string[]) => examples.filter(({ language }) => languages.includes(language));
  const typescript = select("ts");
  const qml = select("qml");

  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);

  try {
    return [
      ...select("json").flatMap(checkJson),
      ...[...select("js"), ...typescript.filter(({ code }) => !isWhole(code))].flatMap(checkSyntax),
      ...checkTypes(typescript.filter(({ code }) => isWhole(code)), folder),
      ...(qml.length > 0 ? await checkQml(qml, folder, project) : []),
    ];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};
