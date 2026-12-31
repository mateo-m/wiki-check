import { createHash } from "node:crypto";
import { basename, extname, join } from "node:path";
import ts from "typescript";

import { type QmlObject, parseQml } from "./qml.js";
import { type Token, listParts, tokenize } from "./tokens.js";

/** A part of the code with a name. The text of a file that has no name of its own is a symbol with the path of the file. */
export type CodeSymbol = {
  /** Such as `qml/Travel.qml#send`. */
  readonly id: string;
  readonly file: string;
  /** Such as `Travel.send`. */
  readonly name: string;
  readonly line: number;
  readonly lastLine: number;
  /** Changes with the code, and not with its comments or its layout. */
  readonly hash: string;
  /** The names that it uses. */
  readonly words: ReadonlySet<string>;
  /** The texts and numbers in it. */
  readonly literals: ReadonlySet<string>;
  /** `false` for the settings in a data file, which have names that other code does not use. */
  readonly isCode: boolean;
  /** `false` for a value that other code cannot name, such as `anchors.fill: parent` in QML. */
  readonly isDeclared: boolean;
};

export type CodeFile = {
  readonly path: string;
  readonly symbols: readonly CodeSymbol[];
  /** The names of the files that it uses, without their folders and endings. */
  readonly uses: ReadonlySet<string>;
  /** `true` when nothing can read the parts of the file, so it is one part. */
  readonly isOpaque?: boolean;
};

export type SourceFile = { readonly path: string; readonly text: string };

const DATA = /\.(?:jsonc?|ya?ml|toml|lock|txt|md|markdown|csv|svg|png|jpe?g|gif|webp|avif|ico|icns|mp[34]|webm|woff2?|[ot]tf|tgz|zip|pdf|qrc|plist|xml|html|css)$|(?:^|\/)(?:qmldir|LICENSE|[^/]*\.txt|\.[^/]*)$/i;
/** The pages are not code, wiki.json has its own place in the lock, and the other files say nothing that a page can describe. */
const IGNORED = /(?:^|\/)(?:wiki\.json|wiki\.lock\.json|bun\.lock|uv\.lock|package-lock\.json|\.gitignore|\.gitattributes|\.editorconfig)$|\.(?:md|markdown)$/i;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

export const createHashOf = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const readNumber = (text: string) => String(Number(text.replaceAll("_", "").replace(/n$/, "")));

type Draft = {
  readonly id: string;
  readonly name: string;
  readonly start: number;
  readonly tokens: readonly Token[];
  /** What else decides the hash, such as the order of the parts inside it. */
  readonly order?: readonly string[];
};

const countLine = (text: string, position: number) => text.slice(0, position).split("\n").length;

const getStem = (path: string) => (path.split("/").at(-1) ?? path).replace(/(?<=.)\.[^.]*$/, "");

const listUses = (tokens: readonly Token[]) =>
  new Set(tokens.flatMap(({ text }) => (/^["'].*\//.test(text) || /^["'].*\.\w+["']$/.test(text) ? [getStem(text.slice(1, -1))] : /^\p{Lu}/u.test(text) ? [text] : [])));

const createSymbol = (file: SourceFile, { id, name, start, tokens, order = [] }: Draft, imports: ReadonlyMap<string, string> = new Map()): CodeSymbol => {
  const words = new Set<string>();
  const literals = new Set<string>();
  const parts = [...listParts(tokens), ...order];

  for (const { text } of tokens) {
    if (/^[\p{L}_$]/u.test(text)) words.add(text);
    else if (/^\.?\d/.test(text)) literals.add(readNumber(text));
    else if (/^["']/.test(text)) literals.add(/^(["'])[^\\]*\1$/.test(text) ? text.slice(1, -1) : text.slice(1, -1).replace(/\\(.)/g, "$1"));
    else if (text.startsWith("`")) {
      literals.add(text.slice(1, -1));
      for (const [, code = ""] of text.matchAll(/\$\{([^`]*?)\}/g)) for (const [word] of code.matchAll(WORD)) words.add(word);
    }
  }

  for (const word of [...words].sort()) if (imports.has(word)) parts.push(`${word}<${imports.get(word)}`);

  return { id, file: file.path, name, line: countLine(file.text, start), lastLine: countLine(file.text, tokens.at(-1)?.end ?? start), hash: createHashOf(parts.join("\0")), words, literals, isCode: true, isDeclared: true };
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
const DIRECTIVE = /^[ \t]*\.(?:pragma|import)\b.*$/gm;

/** Tells whether the place of a value in the file matters, because it calls something or uses another part when the file loads. */
const isOrdered = (node: ts.Node | undefined, names: ReadonlySet<string>): boolean => {
  if (!node || ts.isFunctionLike(node) || ts.isTypeNode(node)) return false;
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node)) return true;
  if (ts.isPrefixUnaryExpression(node) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
  if (ts.isIdentifier(node) && names.has(node.text)) return true;

  return ts.forEachChild(node, (child) => isOrdered(child, names) || undefined) ?? false;
};

const readScript = (file: SourceFile): CodeFile => {
  const source = ts.createSourceFile(file.path, file.text.replace(DIRECTIVE, (line) => " ".repeat(line.length)), ts.ScriptTarget.ESNext, true, /\.[jt]sx$/.test(file.path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  if ((source as unknown as { readonly parseDiagnostics: readonly unknown[] }).parseDiagnostics.length > 0) return createFile(file, [readWhole(file, true)], true);

  const imports = new Map<string, string>();
  const drafts: Draft[] = [];
  const rest: Token[] = [];
  /** The parts that run when the file loads, in their order. */
  const order: string[] = [];
  const createName = nameOnce();
  const all = tokenize(file.text);
  const select = (start: number, end: number) => all.filter((token) => token.start >= start && token.end <= end);
  const values = new Set(source.statements.flatMap((node) => (ts.isVariableStatement(node) ? node.declarationList.declarations.map(({ name }) => name.getText(source)) : ts.isClassDeclaration(node) || ts.isEnumDeclaration(node) ? [node.name?.text ?? ""] : [])));

  const add = (name: string, node: ts.Node, { tokens = select(node.getStart(source), node.end), inner = [] }: { tokens?: readonly Token[]; inner?: readonly string[] } = {}) => {
    const unique = createName(name);

    drafts.push({ id: `${file.path}#${unique}`, name: unique, start: node.getStart(source), tokens, order: inner });

    return unique;
  };

  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const from = (node.moduleSpecifier as ts.StringLiteral).text;
      const { name, namedBindings: bindings } = node.importClause;
      const kind = node.importClause.isTypeOnly ? "type " : "";

      if (name) imports.set(name.text, `${kind}default:${from}`);
      if (bindings && ts.isNamespaceImport(bindings)) imports.set(bindings.name.text, `${kind}*:${from}`);
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) imports.set(item.name.text, `${kind || (item.isTypeOnly ? "type " : "")}${(item.propertyName ?? item.name).text}:${from}`);
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      const head = select(node.getStart(source), node.exportClause.getStart(source));
      const from = node.moduleSpecifier ? select(node.moduleSpecifier.getStart(source), node.moduleSpecifier.end) : [];

      for (const item of node.exportClause.elements) add(item.name.text, item, { tokens: [...head, ...select(item.getStart(source), item.end), ...from] });
    } else if (ts.isVariableStatement(node)) {
      const [first] = node.declarationList.declarations;
      const head = first ? select(node.getStart(source), first.getStart(source)) : [];

      for (const declaration of node.declarationList.declarations) {
        const name = add(ts.isIdentifier(declaration.name) ? declaration.name.text : declaration.name.getText(source).replace(/\s+/g, " "), declaration, { tokens: [...head, ...select(declaration.getStart(source), declaration.end)] });

        if (isOrdered(declaration.initializer, values)) order.push(name);
      }
    } else if (ts.isClassDeclaration(node)) {
      const name = node.name?.text ?? "default";
      const members = node.members.filter((member) => member.name !== undefined || ts.isConstructorDeclaration(member));
      const isInside = (token: Token) => members.some((member) => token.start >= member.getStart(source) && token.end <= member.end);
      const fields = node.members.flatMap((member) => (ts.isPropertyDeclaration(member) ? (isOrdered(member.initializer, values) || member.initializer?.getText(source).includes("this") ? [member.name.getText(source)] : []) : ts.isClassStaticBlockDeclaration(member) ? ["static"] : []));
      const unique = add(name, node, { tokens: select(node.getStart(source), node.end).filter((token) => !isInside(token)), inner: fields.length > 1 ? fields : [] });

      for (const member of members) add(`${name}.${member.name?.getText(source) ?? "constructor"}`, member);
      if (node.heritageClauses || node.modifiers?.some(ts.isDecorator) || node.members.some((member) => (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0)) order.push(unique);
    } else if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
      add(node.name?.text ?? "default", node);
    } else {
      const tokens = select(node.getStart(source), node.end);

      rest.push(...tokens);
      order.push(`(${listParts(tokens).join(" ")})`);
    }
  }

  for (const { 0: line, index } of [...file.text.matchAll(DIRECTIVE)].reverse()) rest.unshift(...select(index, index + line.length));

  const [start] = /^#!.*/.exec(file.text) ?? [];

  if (start) rest.unshift({ text: start, start: 0, end: start.length, isLast: true });

  const symbols = drafts.map((draft) => createSymbol(file, draft, imports));
  // A name that nothing here uses still loads its module, and it can be there for others.
  const unused = [...imports].filter(([name]) => !symbols.some(({ words }) => words.has(name)) && !rest.some(({ text }) => text === name)).map(([name, from]) => `${name}<${from}`);
  const loads = [...(order.length > 1 ? order : []), ...unused];
  const own = rest.length + loads.length > 0 ? [createSymbol(file, { id: file.path, name: basename(file.path), start: rest[0]?.start ?? 0, tokens: rest, order: loads }, imports)] : [];

  return { path: file.path, symbols: [...own, ...symbols], uses: listUses(all) };
};

const CLOSES: Readonly<Record<string, string>> = { "}": "{", ")": "(", "]": "[" };

const hasPairs = (tokens: readonly Token[]) => {
  const open: string[] = [];

  return tokens.every(({ text }) => {
    if (/^[{([]$/.test(text)) open.push(text);

    return !CLOSES[text] || open.pop() === CLOSES[text];
  }) && open.length === 0;
};

const readQml = (file: SourceFile): CodeFile => {
  if (!hasPairs(tokenize(file.text))) return createFile(file, [readWhole(file, true)], true);

  const { header, root } = parseQml(file.text);
  const type = basename(file.path, ".qml");
  const createName = nameOnce();
  /** Qt draws the items in this order. */
  const listOrder = ({ members }: QmlObject) => {
    const names = members.filter(({ kind }) => kind === "object").map(({ name }) => name);

    return names.length > 1 ? names : [];
  };

  const read = (object: QmlObject, place: string): readonly CodeSymbol[] =>
    object.members.flatMap((member) => {
      const name = createName(`${place}${member.name}`);
      const isDeclared = member.kind === "property" || member.kind === "signal" || member.kind === "method" || (member.child?.members.some((other) => other.kind === "binding" && other.name === "id") ?? false);
      const own = { ...createSymbol(file, { id: `${file.path}#${name}`, name: `${type}.${name}`, start: member.start, tokens: member.tokens, order: member.child ? listOrder(member.child) : [] }), isDeclared };

      return member.child ? [own, ...read(member.child, `${name}.`)] : [own];
    });

  return {
    ...{ path: file.path, uses: listUses(tokenize(file.text)) },
    symbols: [createSymbol(file, { id: file.path, name: type, start: 0, tokens: header, order: root ? listOrder(root) : [] }), ...(root ? read(root, "") : [])],
  };
};

const createFile = ({ path }: SourceFile, symbols: readonly CodeSymbol[], isOpaque = false): CodeFile => ({ path, symbols, uses: new Set(), isOpaque });

const readWhole = (file: SourceFile, isCode: boolean): CodeSymbol => {
  const text = file.text.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").trim();

  return {
    ...{ id: file.path, file: file.path, name: basename(file.path), line: 1, lastLine: countLine(text, text.length), hash: createHashOf(text), isCode, isDeclared: false },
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

/** A dot in a key does not mean a key inside another one. */
/** The name of a key in a path such as `scripts."test:qml"`. */
export const quoteKey = (key: string) => (/^[\w$-]+$/.test(key) ? key : JSON.stringify(key));

/** The line of a key, or of a key inside it. It is only for the reader, so the first text that fits is enough. */
const findKeyLine = (text: string, keys: readonly string[]) => {
  let position = 0;

  for (const key of keys) {
    const found = new RegExp(`(?<=(?:^|[{,[.])[ \\t]*)["']?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?(?=\\s*[\\]:=.])`, "m").exec(text.slice(position));

    if (!found) break;
    position += found.index;
  }

  return countLine(text, position);
};

const isGroup = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const readData = (file: SourceFile): CodeFile => {
  const data = parseData(file);

  if (!isGroup(data)) return createFile(file, [readWhole(file, false)], true);

  const values = Object.entries(data).flatMap(([key, value]): (readonly [readonly string[], unknown])[] =>
    isGroup(value) && Object.keys(value).length > 0 ? Object.entries(value).map(([name, item]) => [[key, name], item]) : [[[key], value]],
  );

  return createFile(
    file,
    values.map(([keys, value]) => {
      const name = keys.map(quoteKey).join(".");
      // Each release changes it, and the check of the versions compares it with the pages.
      const isVersion = (file.path === "package.json" && name === "version") || (file.path === "pyproject.toml" && name === "project.version");

      return {
        ...{ id: `${file.path}#${name}`, file: file.path, name, line: findKeyLine(file.text, keys), lastLine: findKeyLine(file.text, keys), hash: createHashOf(isVersion ? "" : (JSON.stringify(value) ?? "")), isCode: false, isDeclared: false },
        ...{ words: new Set<string>(), literals: new Set(isVersion ? [] : listTexts(value)) },
      };
    }),
  );
};

type PythonFile = { readonly uses: readonly string[]; readonly symbols: readonly PythonSymbol[] };
type PythonSymbol = { readonly name: string; readonly line: number; readonly lastLine: number; readonly text: string; readonly words: readonly string[]; readonly literals: readonly string[] };

export const findPython = () => {
  const names = [process.env.WIKI_CHECK_PYTHON, "python3", "python"].filter((name) => name !== undefined && name !== "");
  const python = names.find((name) => Bun.which(name as string) && Bun.spawnSync([name as string, "-c", "import ast; ast.unparse"], { stdout: "ignore", stderr: "ignore" }).success);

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

    if (!answer) return createFile(file, [readWhole(file, true)], true);

    return {
      ...{ path: file.path, uses: new Set(answer.uses) },
      symbols: answer.symbols.map(({ name, line, lastLine, text, words, literals }) => ({
        ...{ id: name ? `${file.path}#${name}` : file.path, file: file.path, name: name || basename(file.path), line, lastLine, hash: createHashOf(text), isCode: true, isDeclared: true },
        ...{ words: new Set(words), literals: new Set(literals) },
      })),
    };
  });
};

const readFile = (file: SourceFile): CodeFile => {
  if (IGNORED.test(file.path)) return createFile(file, []);
  if (/\.[cm]?[jt]sx?$/.test(file.path)) return readScript(file);
  if (extname(file.path) === ".qml") return readQml(file);

  return DATA.test(file.path) ? readData(file) : createFile(file, [readWhole(file, true)], true);
};

export const readCode = (files: readonly SourceFile[]): readonly CodeFile[] => {
  const python = readPython(files.filter(({ path }) => path.endsWith(".py")));
  let next = 0;

  return files.map((file) => (file.path.endsWith(".py") ? (python[next++] as CodeFile) : readFile(file)));
};
