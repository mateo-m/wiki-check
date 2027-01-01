import { createHash } from "node:crypto";
import { basename, extname, join } from "node:path";
import ts from "typescript";

import { type Edit, type Piece, findFirst, listLayout, rewrite, sortEdits } from "./layout.js";
import { getTypeName, parse, parseValue } from "./names.js";
import { type QmlMember, type QmlObject, parseQml } from "./qml.js";
import { type FreeName, type Origin, type Reference, createScriptReader, keepOnce, listFreeNames } from "./scopes.js";
import { type Token, tokenize } from "./tokens.js";

/** A part of the code with a name. The text of a file that has no name of its own is a symbol with the path of the file. */
export type CodeSymbol = {
  /** Such as `qml/Travel.qml#send`. */
  readonly id: string;
  readonly file: string;
  /** Such as `Travel.send`. */
  readonly name: string;
  readonly line: number;
  readonly lastLine: number;
  /** Changes with everything in the part, except what the reader of the language leaves out too. */
  readonly hash: string;
  /** All names in it. */
  readonly words: ReadonlySet<string>;
  /** The names with which it reaches other parts. */
  readonly references: readonly Reference[];
  /** The texts and numbers in it. */
  readonly literals: ReadonlySet<string>;
  /** `false` for the settings in a data file, which have names that other code does not use. */
  readonly isCode: boolean;
  /** `false` for a value that other code cannot name, such as `anchors.fill: parent` in QML. */
  readonly isDeclared: boolean;
  /** Other files can import it under any name. */
  readonly isDefault?: boolean;
};

export type CodeFile = {
  readonly path: string;
  readonly symbols: readonly CodeSymbol[];
  /** Changes with everything that is in no part, such as the imports and the order of the parts. `null` for a file that the check leaves out. */
  readonly rest: string | null;
  /** What tells which files it uses, such as `./limit.js`, or `Hand` for the QML file with this name. */
  readonly uses: ReadonlySet<string>;
  /** The files whose names it gives to others with `export *`, as the code writes them. */
  readonly passes?: readonly string[];
  /** The type that the root of a QML file extends. */
  readonly base?: string;
  /** `true` when nothing can read the parts of the file, so it is one part. */
  readonly isOpaque?: boolean;
  /** Why a file that should have parts has none. */
  readonly problem?: string;
};

export type SourceFile = { readonly path: string; readonly text: string; /** The text with the line ends of the file, where they count. */ readonly exact?: string };

/** The files that the check leaves out in each project. Other files of Git that say nothing for a page belong in `ignore`. */
export const LEFT_OUT = ["wiki.lock.json", "**/bun.lock", "**/uv.lock", "**/package-lock.json", "**/.gitignore", "**/.gitattributes", "**/.editorconfig", "**/*.md", "**/*.markdown"];
const IGNORED = LEFT_OUT.map((pattern) => new Bun.Glob(pattern));
/** Files without names that a page could use. */
const DATA = /\.(?:txt|csv|svg|png|jpe?g|gif|webp|avif|ico|icns|mp[34]|webm|woff2?|[ot]tf|tgz|zip|pdf|qrc|plist|xml|html|css|lock)$|(?:^|\/)(?:qmldir|LICENSE|\.[^/]*)$/i;
/** What a file calls the part that it imports without a name. No code has this word. */
export const DEFAULT_IMPORT = "the default import";
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

export const createHashOf = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const readNumber = (text: string) => String(Number(text.replaceAll("_", "").replace(/n$/, "")));

/** Places in a file that belong to one name. The parts inside them have their own draft. */
type Draft = {
  readonly id: string;
  readonly name: string;
  readonly spans: readonly (readonly [number, number])[];
  /** What else decides what the part is, such as the file that an export comes from. */
  readonly origin?: string;
  readonly words?: ReadonlySet<string>;
  readonly references?: readonly Reference[];
  readonly literals?: ReadonlySet<string>;
  readonly isCode?: boolean;
  readonly isDeclared?: boolean;
  readonly isDefault?: boolean;
};

const countLine = (text: string, position: number) => text.slice(0, position).split("\n").length;

const listUses = (tokens: readonly Token[]) =>
  new Set(tokens.flatMap(({ text }) => (/^["'](?:\.{1,2}|.*\/.*|.*\.\w+)["']$/.test(text) ? [text.slice(1, -1)] : /^\p{Lu}/u.test(text) ? [text] : [])));

const readWords = (tokens: readonly Token[]) => {
  const words = new Set<string>();
  const literals = new Set<string>();

  for (const { text } of tokens) {
    if (/^[\p{L}_$]/u.test(text)) words.add(text);
    else if (/^\.?\d/.test(text)) literals.add(readNumber(text));
    else if (/^["']/.test(text)) literals.add(/^(["'])[^\\]*\1$/.test(text) ? text.slice(1, -1) : text.slice(1, -1).replace(/\\(.)/g, "$1"));
    else if (text.startsWith("`")) {
      literals.add(text.slice(1, -1));
      for (const [, code = ""] of text.matchAll(/\$\{([^`]*?)\}/g)) for (const [word] of code.matchAll(WORD)) words.add(word);
    }
  }

  return { words, literals };
};

const NO_WORDS: ReadonlySet<string> = new Set();

/**
 * Makes the parts of a file. Each character belongs to a part or to the rest, so no change can be in neither of them.
 * A part, and the rest, have only the names of the parts inside them, in their order.
 */
const splitFile = ({ path, text }: SourceFile, drafts: readonly Draft[], layout: readonly Edit[]) => {
  const holes = drafts.flatMap(({ name, spans }) => spans.map(([start, end]): Edit => ({ start, end, text: `\0${name}\0` })));
  const edits = sortEdits([...layout, ...holes]);
  const write = (start: number, end: number) => rewrite(text, start, end, edits);

  return {
    rest: createHashOf(write(-1, text.length + 1)),
    symbols: drafts.map(({ id, name, spans, origin = "", words = NO_WORDS, references = [], literals = NO_WORDS, isCode = true, isDeclared = true, isDefault = false }): CodeSymbol => ({
      ...{ id, file: path, name: name || basename(path), words, references, literals, isCode, isDeclared, isDefault },
      ...{ line: countLine(text, spans[0]?.[0] ?? 0), lastLine: countLine(text, spans.at(-1)?.[1] ?? 0) },
      hash: createHashOf([...spans.map(([start, end]) => write(start, end)), origin].join("\0")),
    })),
  };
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
const DIRECTIVE = /((?:\s|\/\/.*|\/\*[^]*?\*\/)*)(\.(?:pragma|import)\b.*)/y;

const listDirectives = (text: string) => {
  const found: Piece[] = [];

  DIRECTIVE.lastIndex = 0;
  for (let match = DIRECTIVE.exec(text); match; match = DIRECTIVE.exec(text)) {
    const start = match.index + (match[1]?.length ?? 0);

    found.push({ start, end: start + (match[2]?.length ?? 0), before: found.length === 0 ? "" : "\n" });
  }

  return found;
};

/** A comment that changes the program, or what a compiler or a bundler makes of it, such as `@jsx h`, `@__PURE__` or a license that stays in the bundle. */
const INSTRUCTION = /[@#]__\w+__|(?:^|\n)[\s/*]*@(?:ts-|vite-|internal)|^\/\*[^]*@jsx|@(?:preserve|license|cc_on)|\b(?:webpack|turbopack)[A-Z]\w*\s*:|^\/[/*]!|^\/\/\/\s*<|^\/\/[#@]\s*source\w+=/;
/** The notice of an author, which goes to the users with the file. */
const LEGAL_NOTICE = /\bcopyright\b|©|\bSPDX-|\blicensed under\b|\bpermission is hereby granted\b|\b(?:MIT|BSD|Apache|ISC)[\w\s.-]* licen[cs]e\b/i;
/** A bundler reads these in front of a call, so they are a part of it. */
const CALL_INSTRUCTION = /[@#]__\w+__/;

/** Finds the comments with instructions or a license in the space between two parts of the code. */
const listInstructions = (text: string, from: number, to: number, pattern = INSTRUCTION) => {
  const space = text.slice(from, to);
  // A license can go on in the comments of the next lines.
  let licenseEnd = -1;

  return [...space.matchAll(/\/\*[^]*?\*\/|\/\/[^\n\r\u2028\u2029]*/g)].flatMap(({ 0: comment, index }) => {
    const end = index + comment.length;
    const isLicense = pattern !== CALL_INSTRUCTION && (LEGAL_NOTICE.test(comment) || (licenseEnd >= 0 && comment.startsWith("//") && /^[ \t]*\n[ \t]*$/.test(space.slice(licenseEnd, index))));

    if (isLicense) licenseEnd = end;

    return isLicense || pattern.test(comment) ? [{ start: from + index, end: from + end }] : [];
  });
};

const parseScript = (path: string, text: string) => {
  const directives = listDirectives(text);
  const last = directives.at(-1)?.end ?? 0;
  const shebang = last === 0 ? (ts.getShebang(text)?.length ?? 0) : 0;

  return { directives, pieces: [...directives, ...(shebang > 0 ? [{ start: 0, end: shebang, before: "" }] : [])], source: ts.createSourceFile(path, `${" ".repeat(last)}${text.slice(last)}`, ts.ScriptTarget.ESNext, true, /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS) };
};

const hasMistake = (source: ts.SourceFile) => (source as unknown as { readonly parseDiagnostics: readonly unknown[] }).parseDiagnostics.length > 0;

type Import = { readonly from: string; readonly name: string; readonly origin: Origin };

const listImports = (source: ts.SourceFile): ReadonlyMap<string, Import> => {
  const imports = new Map<string, Import>();

  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !node.importClause) continue;

    const file = (node.moduleSpecifier as ts.StringLiteral).text;
    const { name, namedBindings: bindings, isTypeOnly } = node.importClause;
    const kind = isTypeOnly ? "type " : "";

    if (name) imports.set(name.text, { from: `${kind}default:${file}`, name: DEFAULT_IMPORT, origin: { file, name: DEFAULT_IMPORT } });
    if (bindings && ts.isNamespaceImport(bindings)) imports.set(bindings.name.text, { from: `${kind}*:${file}`, name: bindings.name.text, origin: { file, name: "" } });
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) {
        const own = (item.propertyName ?? item.name).text;

        imports.set(item.name.text, { from: `${kind || (item.isTypeOnly ? "type " : "")}${own}:${file}`, name: own, origin: { file, name: own === "default" ? DEFAULT_IMPORT : own } });
      }
    }
  }

  return imports;
};

const isDefaultExport = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword) ?? false);

/** `import "release.js" as Release` in QML and `.import "release.js" as Release` in its scripts give a file another name. */
const listAliases = (text: string) => [...text.matchAll(/^\s*\.?import\s+"([^"]+\.m?js)"\s+as\s+(\w+)/gm)].map(([, file = "", alias = ""]): readonly [string, Origin] => [alias, { file, name: "" }]);

const readScript = (file: SourceFile): CodeFile => {
  const { path, text } = file;
  const { source, directives, pieces } = parseScript(path, text);

  if (hasMistake(source)) return readWhole(file, true);

  const imports = listImports(source);
  const createName = nameOnce();
  const { tokens } = tokenize(text);
  const origins = new Map([...[...imports].map(([name, { origin }]) => [name, origin] as const), ...listAliases(text)]);
  const readName = createScriptReader(source, origins, DEFAULT_IMPORT);
  const reached = listFreeNames(source).map((name) => ({ start: name.start, end: name.start, references: readName(name) })).sort((a, b) => a.start - b.start);
  const places: (Omit<Draft, "words" | "literals"> & { /** Such as `export { default as Timer }`. */ readonly isDefaultAgain?: boolean })[] = [];
  const passes: string[] = [];
  const rest: [number, number][] = directives.map(({ start, end }) => [start, end]);
  const getSpan = (node: ts.Node) => [listInstructions(source.text, node.pos, node.getStart(source), CALL_INSTRUCTION)[0]?.start ?? node.getStart(source), node.end] as const;

  const add = (name: string, node: ts.Node, more: Partial<(typeof places)[number]> = {}) => {
    const unique = createName(name);

    places.push({ id: `${path}#${unique}`, name: unique, spans: [getSpan(node)], ...more });
  };

  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) && node.importClause) continue;
    if (ts.isExportDeclaration(node) && node.exportClause) {
      // Each name depends on the words around the brackets too.
      const origin = `${node.isTypeOnly ? "type " : ""}${node.moduleSpecifier?.getText(source) ?? ""}`;

      if (ts.isNamespaceExport(node.exportClause)) add(node.exportClause.name.text, node);
      else for (const item of node.exportClause.elements) add(item.name.text, item, { origin, isDefaultAgain: item.propertyName?.text === "default" });
    } else if (ts.isVariableStatement(node)) {
      const { declarations } = node.declarationList;
      const origin = text.slice(node.getStart(source), declarations[0]?.getStart(source));

      for (const declaration of declarations) add(declaration.name.getText(source).replace(/\s+/g, " "), declarations.length === 1 ? node : declaration, declarations.length === 1 ? {} : { origin });
    } else if (ts.isClassDeclaration(node)) {
      const name = node.name?.text ?? "default";

      add(name, node, { isDefault: isDefaultExport(node) });
      for (const member of node.members) if (member.name || ts.isConstructorDeclaration(member)) add(`${name}.${member.name?.getText(source) ?? "constructor"}`, member);
    } else if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
      add(node.name?.text ?? "default", node, { isDefault: isDefaultExport(node) });
    } else {
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) passes.push((node.moduleSpecifier as ts.StringLiteral).text);
      rest.push([...getSpan(node)]);
    }
  }

  if (rest.length > 0) places.unshift({ id: path, name: "", spans: rest });

  const drafts = places.map((draft): Draft => {
    const isInside = ({ start, end }: Pick<Token, "start" | "end">, spans: Draft["spans"]) => spans.some(([from, to]) => start >= from && end <= to);
    const own = draft.spans.flatMap(([from, to]) => tokens.slice(findFirst(tokens, from), findFirst(tokens, to)));
    const [[from, to] = [0, 0]] = draft.spans;
    const inner = places.filter((other) => other !== draft && draft.id.includes("#") && other.spans.every(([start, end]) => start >= from && end <= to));
    const { words, literals } = readWords(own.filter((token) => !inner.some(({ spans }) => isInside(token, spans))));
    const references = keepOnce(draft.spans.flatMap(([from, to]) => reached.slice(findFirst(reached, from), findFirst(reached, to))).filter((item) => !inner.some(({ spans }) => isInside(item, spans))).flatMap((item) => item.references));
    const used = [...words].sort().flatMap((word) => imports.get(word) ?? []);

    // `import { limit as max }` uses `limit`, and the code says only `max`.
    for (const { name } of used) words.add(name);
    if (draft.isDefaultAgain) words.add(DEFAULT_IMPORT);

    return { ...draft, words, references, literals, origin: [draft.origin ?? "", ...used.map(({ from: place }) => place)].join("\0") };
  });

  const layout = keepSame(text, listLayout(text, listPieces(source, pieces)), (other) => {
    const again = parseScript(path, other);

    return [...again.pieces.map(({ start, end }) => other.slice(start, end)), ...listTree(again.source)];
  });

  return { path, uses: listUses(tokens), passes, ...splitFile(file, drafts, layout) };
};

/** A node with its kind and the number of its parts, and the text of a node without parts, with the instructions between them. Two scripts with the same list are the same program. */
const listTree = (source: ts.SourceFile): readonly string[] => {
  const tree: string[] = [];
  let position = ts.getShebang(source.text)?.length ?? 0;

  const visit = (node: ts.Node) => {
    if (isComment(node)) return;

    const children = node.getChildren(source);

    if (children.length === 0) {
      tree.push(...listInstructions(source.text, position, getLeafStart(node, source)).map(({ start, end }) => source.text.slice(start, end)));
      position = Math.max(position, node.end);
    }
    tree.push(children.length === 0 ? `${node.kind} ${getLeafText(node, source)}` : `${node.kind}:${children.length}`);
    children.forEach(visit);
  };

  visit(source);

  return [`${hasMistake(source)}`, ...tree];
};

/** Our own idea of what means nothing can be wrong. The reader of the language then sees another program, and all the text counts. */
const keepSame = (text: string, layout: readonly Edit[], read: (text: string) => readonly string[]) => {
  const before = read(text);
  const after = read(rewrite(text, -1, text.length + 1, layout));

  return before.length === after.length && before.every((item, index) => item === after[index]) ? layout : [];
};

const isComment = (node: ts.Node) => node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;

/** The space in the text of JSX is a part of the text. */
const getLeafStart = (node: ts.Node, source: ts.SourceFile) => (node.kind === ts.SyntaxKind.JsxText ? node.pos : node.getStart(source));

const getLeafText = (node: ts.Node, source: ts.SourceFile) => source.text.slice(getLeafStart(node, source), node.end);

/** Lists the pieces of a script. The end of a statement is a new line, because the code does not always have a sign there. */
const listPieces = (source: ts.SourceFile, first: readonly Piece[] = []): readonly Piece[] => {
  const pieces = [...first];
  const ends = new Set(first.map(({ end }) => end));
  let position = first.at(-1)?.end ?? 0;

  const add = (start: number, end: number) => pieces.push({ start, end, before: pieces.length === 0 ? "" : ends.has(pieces.at(-1)?.end ?? 0) ? "\n" : " " });

  const visit = (node: ts.Node) => {
    if (isComment(node)) return;

    const children = node.getChildren(source);

    if (children.length > 0) {
      children.forEach(visit);
      if (ts.isStatement(node) || ts.isClassElement(node) || ts.isTypeElement(node)) ends.add(node.end);

      return;
    }

    const start = getLeafStart(node, source);

    for (const comment of listInstructions(source.text, position, start)) {
      add(comment.start, comment.end);
      // Such a comment can go up to the end of its line, and an instruction for the next line stays in front of it.
      ends.add(comment.end);
    }
    if (node.end > start) add(start, node.end);
    position = Math.max(position, node.end);
  };

  visit(source);

  return pieces;
};

const CLOSES: ReadonlyMap<string, string> = new Map([["}", "{"], [")", "("], ["]", "["]]);

const hasPairs = (tokens: readonly Token[]) => {
  const open: string[] = [];

  return tokens.every(({ text }) => {
    if (/^[{([]$/.test(text)) open.push(text);

    return !CLOSES.has(text) || open.pop() === CLOSES.get(text);
  }) && open.length === 0;
};

/** An object around a part of a QML file, and its name as in `list.row`. */
type Around = { readonly type: string; readonly place: string };

const joinNames = (place: string, name: string) => (place === "" ? name : `${place}.${name}`);

/** Tells what a member of a QML object reaches. The objects around it come from the inside to the outside. */
const createQmlReader = (text: string, root: QmlObject) => {
  const ids = new Map<string, Around>();
  const aliases = new Map(listAliases(text));

  const collect = (object: QmlObject, place: string) => {
    if (object.id) ids.set(object.id, { type: getTypeName(object.type), place });
    for (const { name, child } of object.members) if (child) collect(child, joinNames(place, name));
  };

  collect(root, "");

  const findIn = (name: string) => ({ type, place }: Around): readonly Reference[] => [{ kind: "own", name: joinNames(place, name) }, { kind: "type", type, name }];
  const nameType = (type: string): Reference => ({ kind: "type", type, name: "" });
  const nameTypes = (words: string) => (words.match(/(?<![\w$])\p{Lu}[\w$]*/gu) ?? []).map(nameType);

  return ({ kind, name, type, value, parameters = [], tokens, child }: QmlMember, around: readonly Around[], group: string): readonly Reference[] => {
    const readName = ({ name: word, owner, file }: FreeName): readonly Reference[] => {
      const alias = aliases.get(owner ?? word);
      const object = ids.get(owner ?? word);

      if (file !== undefined) return [{ kind: "file", file, name: word }];
      if (alias) return [{ kind: "file", file: alias.file, name: owner === undefined ? "" : word }];
      if (owner === undefined) return object ? [{ kind: "own", name: object.place }] : /^\p{Lu}/u.test(word) ? [nameType(word)] : around.flatMap(findIn(word));
      if (object) return findIn(word)(object);

      return [/^\p{Lu}/u.test(owner) ? { kind: "type", type: owner, name: word } : { kind: "member", name: word }];
    };
    const source = kind === "method" ? parse(text.slice(tokens[0]?.start, tokens.at(-1)?.end)) : value && kind !== "enum" ? parseValue(value) : null;
    // `x: 1`, `delegate: Row {}` and `NumberAnimation on x` all set a property of the object around them.
    const isPlain = kind === "object" && (tokens[0]?.text === "component" || name === child?.id || name === child?.type);
    const [set = ""] = (group || (kind === "property" || kind === "signal" || kind === "method" || kind === "enum" || kind === "other" || isPlain ? "" : name.replace(/^.*\.on\./, ""))).split(".");
    const [object] = around;

    return keepOnce([
      ...(set === "" || !object ? [] : /^\p{Lu}/u.test(set) ? [nameType(set)] : [{ kind: "type", type: object.type, name: set } as const]),
      ...(child && child.type !== "" ? [nameType(getTypeName(child.type))] : []),
      ...nameTypes(`${type ?? ""} ${kind === "signal" ? parameters.join(" ") : ""}`),
      ...(source ? listFreeNames(source).flatMap(readName) : []),
      // `Loader` takes a file as a text.
      ...tokens.flatMap(({ text: part }): readonly Reference[] => (/^["'][\w./-]+\.qml["']$/.test(part) ? [{ kind: "file", file: part.slice(1, -1), name: "" }] : [])),
    ]);
  };
};

const readQml = (file: SourceFile): CodeFile => {
  const { path, text } = file;
  const { header, root, tokens, isRight, isUnclear } = parseQml(text);

  if (!hasPairs(tokens) || !root || !isRight) return readWhole(file, true);

  const type = basename(path, ".qml");
  const createName = nameOnce();
  const listReferences = createQmlReader(text, root);

  const read = (object: QmlObject, place: string, around: readonly Around[], group = ""): readonly Draft[] =>
    object.members.flatMap((member) => {
      const path = `${place}${member.name}`;
      const name = createName(path);
      const isComponent = member.kind === "object" && member.tokens[0]?.text === "component";
      const isDeclared = member.kind === "property" || member.kind === "signal" || member.kind === "method" || isComponent || (member.child ? member.child.id !== null : false);
      const own = { id: `${file.path}#${name}`, name: `${type}.${name}`, spans: [[member.start, member.end] as const], ...readWords(member.tokens), references: listReferences(member, around, group), isDeclared };

      if (!member.child) return [own];

      const inside = member.kind === "group" ? around : [{ type: getTypeName(member.child.type), place: path }, ...around];

      return [own, ...read(member.child, `${name}.`, inside, member.kind === "group" ? group || member.name : "")];
    });

  const listNotes = (from: number, to: number) => listInstructions(text, from, to, LEGAL_NOTICE).map((note): Piece => ({ ...note, before: "\n" }));
  const pieces = tokens.flatMap(({ start, end }, index): readonly Piece[] => {
    const last = tokens[index - 1];
    const notes = listNotes(last?.end ?? 0, start);

    return [...notes, { start, end, before: notes.length > 0 || last?.isLast ? "\n" : last ? " " : "" }];
  });
  const layout = isUnclear ? [] : listLayout(text, [...pieces, ...listNotes(tokens.at(-1)?.end ?? 0, text.length)]);
  const { rest, symbols } = splitFile(file, read(root, "", [{ type: getTypeName(root.type), place: "" }]), layout);

  // The root object is the file itself, so what is left of it is a part and no rest.
  return {
    ...{ path, uses: listUses(tokens), rest: "", base: getTypeName(root.type) },
    symbols: [{ id: path, file: path, name: type, line: 1, lastLine: countLine(text, text.length), hash: rest, ...readWords(header), references: [{ kind: "type", type: getTypeName(root.type), name: "" }], isCode: true, isDeclared: true }, ...symbols],
  };
};

const readWhole = ({ path, text, exact = text }: SourceFile, isCode: boolean, problem?: string): CodeFile => {
  if (text.trim() === "") return { path, symbols: [], rest: createHashOf(exact), uses: NO_WORDS };

  const symbol: CodeSymbol = {
    ...{ id: path, file: path, name: basename(path), line: 1, lastLine: countLine(text, text.length), hash: createHashOf(exact), isCode, isDeclared: false, references: [] },
    words: new Set([...text.matchAll(WORD)].map(([word]) => word)),
    literals: new Set([...text.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map(([, a, b]) => a ?? b ?? "")),
  };

  return { path, symbols: [symbol], rest: "", uses: NO_WORDS, isOpaque: true, ...(problem ? { problem } : {}) };
};

/** The name of a key in a path such as `scripts."test:qml"`. A dot in a key does not mean a key inside another one. */
export const quoteKey = (key: string) => (/^[\w$-]+$/.test(key) ? key : JSON.stringify(key));

type Setting = { readonly keys: readonly string[]; readonly spans: readonly (readonly [number, number])[]; readonly literals: ReadonlySet<string> };

/** Each release changes the version, and the check of the versions compares it with the pages. */
const isVersion = (path: string, name: string) => (path === "package.json" && name === "version") || (path === "pyproject.toml" && name === "project.version");

const createDataFile = (file: SourceFile, settings: readonly Setting[], layout: readonly Edit[]): CodeFile => {
  const createName = nameOnce();
  const drafts = settings.map(({ keys, spans, literals }): Draft => {
    const name = createName(keys.map(quoteKey).join("."));

    return { id: `${file.path}#${name}`, name, spans, literals: isVersion(file.path, name) ? NO_WORDS : literals, isCode: false, isDeclared: false };
  });
  const { rest, symbols } = splitFile(file, drafts, layout);

  return { path: file.path, uses: NO_WORDS, rest, symbols: symbols.map((symbol) => (isVersion(file.path, symbol.name) ? { ...symbol, hash: "" } : symbol)) };
};

const readJson = (file: SourceFile): CodeFile => {
  const source = ts.parseJsonText(file.path, file.text);
  const root = source.statements[0]?.expression;

  if (hasMistake(source) || !root || !ts.isObjectLiteralExpression(root)) return readWhole(file, false);

  const list = (object: ts.ObjectLiteralExpression, outer: readonly string[]): readonly Setting[] =>
    object.properties.flatMap((node): readonly Setting[] => {
      const keys = [...outer, (node.name as ts.StringLiteral).text];

      if (outer.length === 0 && ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer) && node.initializer.properties.length > 0) return list(node.initializer, keys);

      const literals = new Set<string>();
      const visit = (child: ts.Node) => {
        if (ts.isLiteralExpression(child)) literals.add(child.text);
        ts.forEachChild(child, visit);
      };

      if (ts.isPropertyAssignment(node)) visit(node.initializer);

      return [{ keys, spans: [[node.getStart(source), node.end]], literals }];
    });

  return createDataFile(file, list(root, []), keepSame(file.text, listLayout(file.text, listPieces(source)), (text) => listTree(ts.parseJsonText(file.path, text))));
};

const isGroup = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const listTexts = (value: unknown): readonly string[] =>
  typeof value === "object" && value !== null ? Object.entries(value).flatMap(([key, item]) => [key, ...listTexts(item)]) : [String(value)];

const KEY = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s#'"&*!|>%@`{}[\],:=-][^#'"{}[\],:=]*))\s*/;

/** The keys at the start of a line of YAML or TOML, such as `a."b.c"` in TOML. */
const readKeys = (line: string, sign: ":" | "="): { readonly keys: readonly string[]; readonly after: string } | null => {
  const keys: string[] = [];
  let left = line;

  for (;;) {
    const [found, double, single, bare = ""] = KEY.exec(left)?.map((part) => part?.trimEnd()) ?? [];

    if (found === undefined) return null;
    left = left.slice(found.length).trimStart();
    keys.push(...(double === undefined && single === undefined ? (sign === "=" ? bare.split(".").map((part) => part.trim()).filter((part) => part !== "") : [bare]) : [double ?? single ?? ""]));
    if (sign === "=" && /^\.?["'\w]/.test(left)) left = left.replace(/^\./, "");
    else break;
  }

  return left.startsWith(sign) && (sign === "=" || /^:(?:\s|$)/.test(left)) ? { keys, after: left.slice(1).replace(/^\s*#.*$/, "").trim() } : null;
};

type Line = { readonly text: string; readonly start: number; readonly end: number };

const listLines = (text: string): readonly Line[] => {
  let start = 0;

  return text.split("\n").map((line) => {
    const own = { text: line, start, end: start + line.length };

    start = own.end + 1;

    return own;
  });
};

const isBlank = ({ text }: Line) => /^\s*(?:#.*)?$/.test(text);

/** The lines of each setting. A reader of the whole format compares its keys with these later, so this only needs to be right for usual files. */
const findYamlKeys = (lines: readonly Line[]) => {
  const found: { keys: readonly string[]; line: number }[] = [];
  let outer: string | null = null;
  let indent = 0;

  for (const [line, { text }] of lines.entries()) {
    if (isBlank(lines[line] as Line)) continue;

    const space = text.length - text.trimStart().length;
    const key = readKeys(text.slice(space), ":");

    if (space === 0) {
      const next = lines.slice(line + 1).find((other) => !isBlank(other))?.text ?? "";

      indent = next.length - next.trimStart().length;
      outer = key && key.after === "" && indent > 0 && readKeys(next.trimStart(), ":") ? (key.keys[0] ?? "") : null;
      found.push({ keys: key && outer === null ? key.keys : [], line });
    } else if (outer !== null && space === indent && key) found.push({ keys: [outer, ...key.keys], line });
  }

  return found;
};

const findTomlKeys = (lines: readonly Line[]) => {
  const found: { keys: readonly string[]; line: number }[] = [];
  let table: readonly string[] = [];

  for (const [line, { text }] of lines.entries()) {
    const [, header] = /^\s*\[\[?([^[\]]+)\]\]?\s*(?:#.*)?$/.exec(text) ?? [];

    if (header !== undefined) {
      table = readKeys(`${header.trim()}=`, "=")?.keys ?? [];
      found.push({ keys: table.length > 1 || text.trimStart().startsWith("[[") ? table.slice(0, 2) : [], line });
      continue;
    }

    const key = readKeys(text, "=");

    if (key) found.push({ keys: [...table, ...key.keys].slice(0, 2), line });
  }

  return found;
};

const readLines = (file: SourceFile, parse: (text: string) => unknown, findKeys: (lines: readonly Line[]) => readonly { readonly keys: readonly string[]; readonly line: number }[]): CodeFile => {
  const read = (text: string) => {
    try {
      const data = parse(text);

      // A YAML file can hold itself, and then it has no such text.
      return { data, form: JSON.stringify(data) };
    } catch {
      return { data: null, form: "" };
    }
  };
  const { data, form } = read(file.text);

  if (!isGroup(data)) return readWhole(file, false);

  const lines = listLines(file.text);
  const comments = lines.flatMap(({ text, start, end }): readonly Edit[] => {
    if (/^\s*#/.test(text)) return [{ start, end: end + 1, text: "" }];

    const place = /\s+#[^"']*$/.exec(text)?.index;

    return place === undefined ? [] : [{ start: start + place, end, text: "" }];
  });
  // A text of many lines can have a line that only looks like a comment.
  const layout = read(rewrite(file.text, 0, file.text.length, comments)).form === form ? comments : [];
  const spans = new Map<string, { keys: readonly string[]; spans: [number, number][] }>();
  const starts = findKeys(lines);

  for (const [index, { keys, line }] of starts.entries()) {
    if (keys.length === 0) continue;

    let last = (starts[index + 1]?.line ?? lines.length) - 1;

    while (last > line && isBlank(lines[last] as Line)) last--;

    const name = JSON.stringify(keys);
    const own = spans.get(name) ?? { keys, spans: [] };

    own.spans.push([(lines[line] as Line).start, (lines[last] as Line).end]);
    spans.set(name, own);
  }

  const values = new Map(Object.entries(data).flatMap(([key, value]) => (isGroup(value) && Object.keys(value).length > 0 ? Object.entries(value).map(([name, item]) => [JSON.stringify([key, name]), item] as const) : [[JSON.stringify([key]), value] as const])));

  if (values.size !== spans.size || [...values.keys()].some((name) => !spans.has(name))) return readWhole(file, false);

  return createDataFile(file, [...spans].map(([name, own]) => ({ ...own, literals: new Set(listTexts(values.get(name))) })), layout);
};

type PythonDraft = { readonly name: string; readonly spans: readonly (readonly [number, number])[]; readonly origin: string; readonly words: readonly string[]; readonly literals: readonly string[]; readonly references: readonly Reference[] };
type PythonFile = { readonly uses: readonly string[]; readonly drafts: readonly PythonDraft[]; readonly layout: readonly (readonly [number, number, string])[] };

export const findPython = () => {
  const names = [process.env.WIKI_CHECK_PYTHON, "python3", "python"].filter((name) => name !== undefined && name !== "");
  const python = names.find((name) => Bun.which(name as string) && Bun.spawnSync([name as string, "-c", "import ast; ast.unparse"], { stdout: "ignore", stderr: "ignore" }).success);

  if (!python) throw new Error("The project has Python files, and there is no Python 3.9 or later to read them. Set WIKI_CHECK_PYTHON to one.");

  return python;
};

/** Reads the files in one process, because the eval reads many of them. */
const readPython = (files: readonly SourceFile[]): readonly CodeFile[] => {
  if (files.length === 0) return [];

  const { stdout, stderr, success } = Bun.spawnSync([findPython(), "-I", join(import.meta.dir, "../tools/symbols.py")], {
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    stdin: Buffer.from(JSON.stringify(files.map(({ text }) => text))),
  });

  if (!success) throw new Error(`The Python files cannot be read:\n${stderr}`);

  return (JSON.parse(stdout.toString()) as readonly (PythonFile | string)[]).map((answer, index) => {
    const file = files[index] as SourceFile;

    // Another version of Python can know the file, so its parts would not be the same everywhere.
    if (typeof answer === "string") return readWhole(file, true, answer);

    const drafts = answer.drafts.map(({ name, words, literals, ...draft }) => ({ ...draft, name, id: name ? `${file.path}#${name}` : file.path, words: new Set(words), literals: new Set(literals) }));

    return { path: file.path, uses: new Set(answer.uses), ...splitFile(file, drafts, answer.layout.map(([start, end, text]) => ({ start, end, text }))) };
  });
};

const readFile = (file: SourceFile): CodeFile => {
  const { path } = file;

  if (IGNORED.some((pattern) => pattern.match(path))) return { path, symbols: [], rest: null, uses: NO_WORDS };
  // The settings of the check are no part of the project, and someone still reads a change of them.
  if (path === "wiki.json") return { path, symbols: [], rest: createHashOf(file.text), uses: NO_WORDS };
  if (/\.[cm]?[jt]sx?$/.test(path)) return readScript(file);
  if (extname(path) === ".qml") return readQml(file);
  if (/\.jsonc?$/.test(path)) return readJson(file);
  if (/\.ya?ml$/.test(path)) return readLines(file, Bun.YAML.parse, findYamlKeys);
  if (path.endsWith(".toml")) return readLines(file, Bun.TOML.parse, findTomlKeys);

  return readWhole(file, !DATA.test(path));
};

export const readCode = (sources: readonly SourceFile[]): readonly CodeFile[] => {
  // All readers of the languages take both line ends as the same.
  const files = sources.map(({ path, text }): SourceFile => ({ path, text: text.replaceAll("\r\n", "\n"), exact: text }));
  const python = readPython(files.filter(({ path }) => path.endsWith(".py")));
  let next = 0;

  return files.map((file) => (file.path.endsWith(".py") ? (python[next++] as CodeFile) : readFile(file)));
};
