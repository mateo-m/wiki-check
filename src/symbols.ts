import { createHash } from "node:crypto";
import { basename, extname, join } from "node:path";
import ts from "typescript";

import { type QmlObject, parseQml } from "./qml.js";
import { type Token, isLayout, tokenize } from "./tokens.js";

/** A part of the code with a name. The text of a file that has no name of its own is a symbol with the path of the file. */
export type CodeSymbol = {
  /** Such as `qml/Travel.qml#send`. */
  readonly id: string;
  readonly file: string;
  /** Such as `Travel.send`. */
  readonly name: string;
  readonly line: number;
  /** Changes with the code, and not with its comments or its layout. */
  readonly hash: string;
  /** The names that it uses. */
  readonly words: ReadonlySet<string>;
  /** The texts and numbers in it. */
  readonly literals: ReadonlySet<string>;
  /** `true` for code that a page must describe. */
  readonly isCode: boolean;
  /** `false` for a value that other code cannot name, such as `anchors.fill: parent` in QML. */
  readonly isDeclared: boolean;
};

export type CodeFile = {
  readonly path: string;
  readonly symbols: readonly CodeSymbol[];
  /** The names of the files that it uses, without their folders and endings. */
  readonly uses: ReadonlySet<string>;
};

export type SourceFile = { readonly path: string; readonly text: string };

const DATA = /\.(?:jsonc?|ya?ml|toml|lock|txt|md|markdown|csv|svg|png|jpe?g|gif|webp|avif|ico|icns|mp[34]|webm|woff2?|[ot]tf|tgz|zip|pdf|qrc|plist|xml|html|css)$|(?:^|\/)(?:qmldir|LICENSE|[^/]*\.txt|\.[^/]*)$/i;
const IGNORED = /(?:^|\/)(?:wiki\.json|wiki\.lock\.json|bun\.lock|uv\.lock|package-lock\.json)$|\.(?:md|markdown)$/i;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

export const createHashOf = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const readNumber = (text: string) => String(Number(text.replaceAll("_", "").replace(/n$/, "")));

type Draft = { readonly id: string; readonly name: string; readonly start: number; readonly tokens: readonly Token[] };

const countLine = (text: string, position: number) => text.slice(0, position).split("\n").length;

const getStem = (path: string) => (path.split("/").at(-1) ?? path).replace(/(?<=.)\.[^.]*$/, "");

const listUses = (tokens: readonly Token[]) =>
  new Set(tokens.flatMap(({ text }) => (/^["'].*\//.test(text) || /^["'].*\.\w+["']$/.test(text) ? [getStem(text.slice(1, -1))] : /^\p{Lu}/u.test(text) ? [text] : [])));

const createSymbol = (file: SourceFile, { id, name, start, tokens }: Draft, imports: ReadonlyMap<string, string> = new Map()): CodeSymbol => {
  const words = new Set<string>();
  const literals = new Set<string>();
  const parts: string[] = [];

  for (const [index, token] of tokens.entries()) {
    const { text } = token;

    if (!isLayout(token, tokens[index + 1])) parts.push(text);
    if (/^[\p{L}_$]/u.test(text)) words.add(text);
    else if (/^\.?\d/.test(text)) literals.add(readNumber(text));
    else if (/^["']/.test(text)) literals.add(/^(["'])[^\\]*\1$/.test(text) ? text.slice(1, -1) : text.slice(1, -1).replace(/\\(.)/g, "$1"));
    else if (text.startsWith("`")) {
      literals.add(text.slice(1, -1));
      for (const [, code = ""] of text.matchAll(/\$\{([^`]*?)\}/g)) for (const [word] of code.matchAll(WORD)) words.add(word);
    }
  }

  for (const word of [...words].sort()) if (imports.has(word)) parts.push(`${word}<${imports.get(word)}`);

  return { id, file: file.path, name, line: countLine(file.text, start), hash: createHashOf(parts.join("\0")), words, literals, isCode: true, isDeclared: true };
};

/** Gives the second symbol with the same name the end `:2`. */
const nameOnce = () => {
  const counts = new Map<string, number>();

  return (name: string) => {
    const count = (counts.get(name) ?? 0) + 1;

    counts.set(name, count);

    return count === 1 ? name : `${name}:${count}`;
  };
};

/** JavaScript for QML can start with lines such as `.pragma library`, which TypeScript does not know. */
const hideDirectives = (text: string) => text.replace(/^[ \t]*\.(?=(?:pragma|import)\b)/gm, (dot) => dot.replace(".", ";"));

const readScript = (file: SourceFile): CodeFile => {
  const source = ts.createSourceFile(file.path, hideDirectives(file.text), ts.ScriptTarget.ESNext, true, /\.[jt]sx$/.test(file.path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = new Map<string, string>();
  const drafts: Draft[] = [];
  const rest: Token[] = [];
  const createName = nameOnce();
  const all = tokenize(file.text);
  const select = (start: number, end: number) => all.filter((token) => token.start >= start && token.end <= end);

  const add = (name: string, node: ts.Node, tokens = select(node.getStart(source), node.end)) => {
    const unique = createName(name);

    drafts.push({ id: `${file.path}#${unique}`, name: unique, start: node.getStart(source), tokens });
  };

  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const from = (node.moduleSpecifier as ts.StringLiteral).text;
      const { name, namedBindings: bindings } = node.importClause;

      if (name) imports.set(name.text, `default:${from}`);
      if (bindings && ts.isNamespaceImport(bindings)) imports.set(bindings.name.text, `*:${from}`);
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) imports.set(item.name.text, `${(item.propertyName ?? item.name).text}:${from}`);
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      const from = node.moduleSpecifier ? select(node.moduleSpecifier.getStart(source), node.moduleSpecifier.end) : [];

      for (const item of node.exportClause.elements) add(item.name.text, item, [...select(item.getStart(source), item.end), ...from]);
    } else if (ts.isVariableStatement(node)) {
      const [first] = node.declarationList.declarations;
      const head = first ? select(node.getStart(source), first.getStart(source)) : [];

      for (const declaration of node.declarationList.declarations) {
        add(ts.isIdentifier(declaration.name) ? declaration.name.text : declaration.name.getText(source).replace(/\s+/g, " "), declaration, [...head, ...select(declaration.getStart(source), declaration.end)]);
      }
    } else if (ts.isClassDeclaration(node)) {
      const name = node.name?.text ?? "default";
      const members = node.members.filter((member) => member.name !== undefined || ts.isConstructorDeclaration(member));
      const isInside = (token: Token) => members.some((member) => token.start >= member.getStart(source) && token.end <= member.end);

      add(name, node, select(node.getStart(source), node.end).filter((token) => !isInside(token)));
      for (const member of members) add(`${name}.${member.name?.getText(source) ?? "constructor"}`, member);
    } else if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
      add(node.name?.text ?? "default", node);
    } else rest.push(...select(node.getStart(source), node.end));
  }

  const [start] = /^#!.*/.exec(file.text) ?? [];

  if (start) rest.unshift({ text: start, start: 0, end: start.length, isLast: true });

  const symbols = drafts.map((draft) => createSymbol(file, draft, imports));

  const own = rest.length > 0 ? [createSymbol(file, { id: file.path, name: basename(file.path), start: rest[0]?.start ?? 0, tokens: rest }, imports)] : [];

  return { path: file.path, symbols: [...own, ...symbols], uses: listUses(all) };
};

const readQml = (file: SourceFile): CodeFile => {
  const { header, root } = parseQml(file.text);
  const type = basename(file.path, ".qml");
  const createName = nameOnce();

  const read = (object: QmlObject, place: string): readonly CodeSymbol[] =>
    object.members.flatMap((member) => {
      const name = createName(`${place}${member.name}`);
      const isDeclared = member.kind === "property" || member.kind === "signal" || member.kind === "method" || (member.child?.members.some((other) => other.kind === "binding" && other.name === "id") ?? false);
      const own = { ...createSymbol(file, { id: `${file.path}#${name}`, name: `${type}.${name}`, start: member.start, tokens: member.tokens }), isDeclared };

      return member.child ? [own, ...read(member.child, `${name}.`)] : [own];
    });

  return {
    ...{ path: file.path, uses: listUses(tokenize(file.text)) },
    symbols: [createSymbol(file, { id: file.path, name: type, start: 0, tokens: header }), ...(root ? read(root, "") : [])],
  };
};

const createFile = ({ path }: SourceFile, symbols: readonly CodeSymbol[]): CodeFile => ({ path, symbols, uses: new Set() });

const readWhole = (file: SourceFile, isCode: boolean): CodeSymbol => {
  const text = file.text.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").trim();

  return {
    ...{ id: file.path, file: file.path, name: basename(file.path), line: 1, hash: createHashOf(text), isCode, isDeclared: false },
    words: new Set([...text.matchAll(WORD)].map(([word]) => word)),
    literals: new Set([...text.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map(([, a, b]) => a ?? b ?? "")),
  };
};

const listTexts = (value: unknown): readonly string[] =>
  typeof value === "object" && value !== null ? Object.entries(value).flatMap(([key, item]) => [key, ...listTexts(item)]) : [String(value)];

const parseData = ({ path, text }: SourceFile): unknown => {
  try {
    if (/\.jsonc?$/.test(path)) return ts.parseConfigFileTextToJson(path, text).config;
    if (/\.ya?ml$/.test(path)) return Bun.YAML.parse(text);
    if (path.endsWith(".toml")) return Bun.TOML.parse(text);
  } catch {
    return null;
  }

  return null;
};

const readData = (file: SourceFile): readonly CodeSymbol[] => {
  const data = parseData(file);

  if (typeof data !== "object" || data === null || Array.isArray(data)) return [readWhole(file, false)];

  const isGroup = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const values = Object.entries(data).flatMap(([key, value]) => (isGroup(value) ? Object.entries(value).map(([name, item]) => [`${key}.${name}`, item] as const) : [[key, value] as const]));

  return values.map(([name, value]) => {
    // Each release changes it, and no page can depend on its value.
    const isVersion = (name === "version" && basename(file.path) === "package.json") || name === "project.version";

    return {
      ...{ id: `${file.path}#${name}`, file: file.path, name, line: 1, hash: createHashOf(isVersion ? "" : (JSON.stringify(value) ?? "")), isCode: false, isDeclared: false },
      ...{ words: new Set<string>(), literals: new Set(isVersion ? [] : listTexts(value)) },
    };
  });
};

type PythonFile = { readonly uses: readonly string[]; readonly symbols: readonly PythonSymbol[] };
type PythonSymbol = { readonly name: string; readonly line: number; readonly text: string; readonly words: readonly string[]; readonly literals: readonly string[] };

export const findPython = () => {
  const names = [process.env.WIKI_CHECK_PYTHON, "python3", "python"].filter((name) => name !== undefined && name !== "");
  const python = names.find((name) => Bun.spawnSync([name as string, "-c", "import ast; ast.unparse"], { stdout: "ignore", stderr: "ignore" }).success);

  if (!python) throw new Error("The project has Python files, and there is no Python 3.9 or later to read them. Set WIKI_CHECK_PYTHON to one.");

  return python;
};

/** Reads the files in one process, because the eval reads thousands of them. */
const readPython = (files: readonly SourceFile[]): readonly CodeFile[] => {
  if (files.length === 0) return [];

  const { stdout, stderr, success } = Bun.spawnSync([findPython(), "-I", join(import.meta.dir, "../tools/symbols.py")], {
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    stdin: Buffer.from(JSON.stringify(files.map(({ text }) => text))),
  });

  if (!success) throw new Error(`The Python files cannot be read:\n${stderr}`);

  return (JSON.parse(stdout.toString()) as readonly (PythonFile | null)[]).map((answer, index) => {
    const file = files[index] as SourceFile;

    if (!answer) return createFile(file, [readWhole(file, true)]);

    return {
      ...{ path: file.path, uses: new Set(answer.uses) },
      symbols: answer.symbols.map(({ name, line, text, words, literals }) => ({
        ...{ id: name ? `${file.path}#${name}` : file.path, file: file.path, name: name || basename(file.path), line, hash: createHashOf(text), isCode: true, isDeclared: true },
        ...{ words: new Set(words), literals: new Set(literals) },
      })),
    };
  });
};

const readFile = (file: SourceFile): CodeFile => {
  if (IGNORED.test(file.path)) return createFile(file, []);
  if (/\.[cm]?[jt]sx?$/.test(file.path)) return readScript(file);
  if (extname(file.path) === ".qml") return readQml(file);

  return createFile(file, DATA.test(file.path) ? readData(file) : [readWhole(file, true)]);
};

export const readCode = (files: readonly SourceFile[]): readonly CodeFile[] => {
  const python = readPython(files.filter(({ path }) => path.endsWith(".py")));
  let next = 0;

  return files.map((file) => (file.path.endsWith(".py") ? (python[next++] as CodeFile) : readFile(file)));
};
