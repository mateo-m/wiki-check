import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";

export type Member = {
  readonly name: string;
  readonly kind: "property" | "method" | "signal" | "option";
  readonly type?: string | undefined;
  /** The value without any setting. `undefined` means that the code does not tell it. */
  readonly default?: string | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly isOptional?: boolean | undefined;
};

/** Something that the documentation must describe. */
export type Entry = {
  readonly name: string;
  /** The title of its section. Without one, the name in code anywhere is enough. */
  readonly title: string | null;
  readonly members: readonly Member[];
  readonly source: string;
};

const IMPLICIT_DEFAULTS: Readonly<Record<string, string>> = {
  string: '""',
  int: "0",
  real: "0",
  double: "0",
  bool: "false",
};

/** Replaces the comments, and the inside of the strings, with spaces. The other characters keep their places. */
const hideText = (code: string) =>
  code.replace(/\/\*[^]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (part) =>
    /^["'`]/.test(part)
      ? `${part[0]}${part.slice(1, -1).replace(/[^\n]/g, "_")}${part[0]}`
      : part.replace(/[^\n]/g, " "),
  );

export const readQmlType = (file: string): readonly Member[] => {
  const code = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const hidden = hideText(code);
  const members: Member[] = [];
  let depth = 0;
  let position = 0;

  for (const line of hidden.split("\n")) {
    const start = depth;
    const original = code.slice(position, position + line.length);

    for (const letter of line) depth += "{([".includes(letter) ? 1 : "})]".includes(letter) ? -1 : 0;
    position += line.length + 1;
    if (start !== 1) continue;

    const property = /^\s*(?:(default|readonly|required)\s+)*property\s+([\w.<>]+)\s+(\w+)\s*(?::\s*)?/.exec(line);
    const action = /^\s*(function|signal)\s+(\w+)/.exec(line);

    if (property) {
      const [head, , type = "", name = ""] = property;
      const value = original.slice(head.length).replace(/\s\/\/.*$/, "").replace(/;\s*$/, "").trim();
      const isReadOnly = /\breadonly\b/.test(head);
      const isLiteral = /^(-?[\d.]+|"[^"]*"|true|false|null|[A-Z]\w*\.[A-Z]\w*)$/.test(value) || /^\(\{\s*\}\)$/.test(value);

      members.push({
        name,
        kind: "property",
        type,
        default: value === "" ? IMPLICIT_DEFAULTS[type] : isLiteral ? value.replace(/^\((.*)\)$/, "$1") : undefined,
        isReadOnly,
      });
    } else if (action) members.push({ name: action[2] ?? "", kind: action[1] === "signal" ? "signal" : "method" });
  }

  return members;
};

/** The types that a `qmldir` gives to the apps. */
export const readQmlFolder = (folder: string): readonly Entry[] =>
  readFileSync(join(folder, "qmldir"), "utf8")
    .split(/\r?\n/)
    .flatMap((line) => {
      const [, name = "", file = ""] = /^\s*(?:singleton\s+)?([A-Z]\w*)\s+[\d.]+\s+(\S+\.qml)/.exec(line) ?? [];

      return name ? [{ name, title: name, members: readQmlType(join(folder, file)), source: join(folder, file) }] : [];
    });

/** The functions and values of a JavaScript file that QML imports. */
export const readScript = (file: string): readonly Entry[] =>
  [...hideText(readFileSync(file, "utf8")).matchAll(/^(?:function|var|let|const)\s+(\w+)/gm)].map(([, name = ""]) => ({
    ...{ name, title: null, members: [], source: file },
  }));

const isRecord = (type: ts.Type) =>
  type.getProperties().length > 0 && type.getCallSignatures().length === 0 && (type.flags & ts.TypeFlags.Object) !== 0;

/** The exports of a TypeScript file. The fields of its object parameters are members. */
export const readExports = (file: string): readonly Entry[] => {
  const config = ts.findConfigFile(dirname(file), ts.sys.fileExists);
  const options = config
    ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, dirname(config)).options
    : {};
  const program = ts.createProgram([file], { ...options, noEmit: true, strict: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const symbol = source && checker.getSymbolAtLocation(source);

  if (!source || !symbol) throw new Error(`${file} has no exports`);

  return checker.getExportsOfModule(symbol).flatMap((exported): readonly Entry[] => {
    const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;

    if (!(target.flags & ts.SymbolFlags.Value)) return [];

    const [signature] = checker.getTypeOfSymbolAtLocation(target, source).getCallSignatures();

    if (!signature) return [{ name: exported.name, title: null, members: [], source: file }];

    const members = signature.getParameters().flatMap((parameter) => {
      const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(parameter, source));
      const declared = type.getProperties().filter((field) => !field.declarations?.some((part) => part.getSourceFile().fileName.includes("node_modules")));

      if (!isRecord(type) || checker.isArrayLikeType(type)) return [];

      return declared.map((field): Member => {
        const isOptional = (field.flags & ts.SymbolFlags.Optional) !== 0;
        const fieldType = checker.getTypeOfSymbolAtLocation(field, source);

        return {
          name: field.name,
          kind: "property",
          type: checker.typeToString(isOptional ? checker.getNonNullableType(fieldType) : fieldType),
          isOptional,
        };
      });
    });

    return [{ name: exported.name, title: exported.name, members, source: file }];
  });
};

/** The options in the usage text of a command. */
export const readCommand = (command: readonly string[], title: string, folder: string): readonly Entry[] => {
  const { stdout, stderr } = Bun.spawnSync([...command], { cwd: folder });
  const usage = `${stdout}${stderr}`;
  const names = [...new Set(usage.match(/(?<![\w-])--[a-z][\w-]*/g))];

  if (!/usage/i.test(usage)) throw new Error(`${command.join(" ")} prints no usage text:\n${usage}`);

  return [{ name: title, title, members: names.map((name) => ({ name, kind: "option" })), source: command.join(" ") }];
};

/** The answer of a program that lists its surface as JSON, for a language that this package cannot read. */
export const readInventory = (command: readonly string[], folder: string): readonly Entry[] => {
  const { stdout, stderr, success } = Bun.spawnSync([...command], { cwd: folder });

  if (!success) throw new Error(`${command.join(" ")} failed:\n${stderr}`);

  return (JSON.parse(stdout.toString()) as Omit<Entry, "source">[]).map((entry) => ({ ...entry, source: command.join(" ") }));
};

export type SurfaceSource =
  | { readonly qml: string }
  | { readonly script: string }
  | { readonly exports: string }
  | { readonly command: readonly string[]; readonly title: string }
  | { readonly inventory: readonly string[] };

export const readSurface = (root: string, sources: readonly SurfaceSource[]): readonly Entry[] =>
  sources
    .flatMap((source) => {
      if ("qml" in source) return readQmlFolder(resolve(root, source.qml));
      if ("script" in source) return readScript(resolve(root, source.script));
      if ("exports" in source) return readExports(resolve(root, source.exports));
      if ("command" in source) return readCommand(source.command, source.title, root);

      return readInventory(source.inventory, root);
    })
    .map((entry) => ({ ...entry, source: entry.source.replace(resolve(root), "").replaceAll("\\", "/").replace(/^\//, "") }));
