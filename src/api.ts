import { basename, dirname, posix, resolve } from "node:path";
import ts from "typescript";

import type { ApiSource } from "./config.js";
import { type QmlMember, type QmlObject, parseQml } from "./qml.js";
import type { SourceFile } from "./symbols.js";

export type Member = {
  readonly name: string;
  readonly kind?: "property" | "signal" | "method" | "enum";
  /** What the first cell of its row shows, such as `send(x, y, now)`. */
  readonly label: string;
  /** The text of the cell, such as `` `bool`, read-only ``. Empty when the code tells no type. */
  readonly type: string;
  /** The text of the cell. Empty when there is no default, or when the code computes it. */
  readonly default: string;
};

/** Something that users can use. It has members for a table, or a signature for a block of code. */
export type Entry = {
  readonly name: string;
  readonly file: string;
  readonly members: readonly Member[];
  readonly signature: string | null;
};

export type Command = { readonly name: string; readonly usage: string };

const IMPLICIT_DEFAULTS: Readonly<Record<string, string>> = { string: '""', int: "0", real: "0", double: "0", bool: "false" };
const LITERAL = /^(?:-?[\d.]+|"[^"]*"|'[^']*'|true|false|null|undefined|[A-Z]\w*\.[A-Z]\w*|\(?\{\s*\}\)?|\[\s*\])$/;

/** A fence of more backticks than the code has in a row, so the code cannot end it. */
export const createFence = (code: string, least: number) => "`".repeat(Math.max(least, ...[...code.matchAll(/`+/g)].map(([run]) => run.length + 1)));

/** The code as Markdown shows it in a line of text. */
export const showCode = (code: string) => {
  const fence = createFence(code, 1);
  const gap = fence.length > 1 ? " " : "";

  return `${fence}${gap}${code}${gap}${fence}`;
};

export const formatCode = (code: string) => (code === "" ? "" : showCode(code.replace(/\s*\n\s*/g, " ")));

const createQmlMember = ({ kind, name, type = "", modifiers = [], value, parameters = [] }: QmlMember): Member => {
  if (kind === "enum") return { name, kind, label: name, type: formatCode(`enum ${value}`), default: "" };
  if (kind === "signal" || kind === "method") return { name, kind, label: `${name}(${parameters.join(", ")})`, type: "", default: "" };

  const isReadOnly = modifiers.includes("readonly");
  const isRequired = modifiers.includes("required");
  const known = value === undefined || type === "alias" ? (isRequired ? "" : (IMPLICIT_DEFAULTS[type] ?? "")) : isReadOnly && !LITERAL.test(value) ? "" : value;

  return {
    ...{ name, kind: "property", label: name, default: formatCode(known.replace(/^\((\{\s*\})\)$/, "$1")) },
    type: `${formatCode(type)}${isReadOnly ? ", read-only" : ""}${isRequired ? ", required" : ""}`,
  };
};

type Files = ReadonlyMap<string, SourceFile>;

const getFile = (files: Files, path: string) => {
  const file = files.get(path);

  if (!file) throw new Error(`wiki.json names ${path}, and Git does not know this file`);

  return file;
};

const listObjects = (object: QmlObject): readonly QmlObject[] => [object, ...object.members.flatMap(({ child }) => (child ? listObjects(child) : []))];

/** Gives an alias the type and the default of its target, when the same file declares the target. */
const resolveAlias = (member: QmlMember, root: QmlObject): QmlMember => {
  if (member.type !== "alias") return member;

  const [id, name] = (member.value ?? "").split(".");
  const target = listObjects(root).find((object) => object.id === id);
  const property = target?.members.find((other) => other.kind === "property" && other.name === name);

  return { ...member, type: (name === undefined ? target?.type : property?.type) ?? "alias", value: property?.value };
};

const PUBLIC_KINDS = new Set(["property", "signal", "method", "enum"]);

/** The types that a `qmldir` gives to the apps, and the other types of the folder that they extend, because an app can use those members too. */
const readQmlFolder = (files: Files, folder: string): readonly Entry[] => {
  const lines = getFile(files, posix.join(folder, "qmldir")).text.split(/\r?\n/);
  const given = lines.flatMap((line) => {
    const [, name = "", version = "", path = ""] = /^\s*(?:singleton\s+)?([A-Z]\w*)\s+(?:([\d.]+)\s+)?(\S+\.qml)\s*(?:#.*)?$/.exec(line) ?? [];
    const [major = Infinity, minor = 0] = version === "" ? [] : version.split(".").map(Number);

    return name ? [{ name, major, minor, file: posix.join(folder, path) }] : [];
  });
  // An app that imports the newest version gets the newest file of each type.
  const newest = new Map(given.toSorted((a, b) => (a.major === b.major ? a.minor - b.minor : a.major - b.major)).map((type) => [type.name, type]));
  const queue: { readonly name: string; readonly file: string }[] = [...new Map(given.map(({ name }) => [name, newest.get(name) as (typeof given)[number]])).values()];
  const entries = new Map<string, Entry>();

  for (let next = queue.shift(); next; next = queue.shift()) {
    const { name, file } = next;

    if (entries.has(name)) continue;

    const { root } = parseQml(getFile(files, file).text);

    if (!root) throw new Error(`${file} has no QML object`);
    entries.set(name, { name, file, signature: null, members: root.members.filter(({ kind }) => PUBLIC_KINDS.has(kind)).map((member) => createQmlMember(resolveAlias(member, root))) });

    const base = posix.join(dirname(file), `${root.type}.qml`);

    if (files.has(base)) queue.push({ name: root.type, file: base });
  }

  return [...entries.values()];
};

/** The functions and values of a JavaScript file that QML imports. */
const readScript = (files: Files, path: string): readonly Entry[] => {
  const source = ts.createSourceFile(path, getFile(files, path).text.replace(/^[ \t]*\.(?=(?:pragma|import)\b)/gm, ";"), ts.ScriptTarget.ESNext, true);
  const members = source.statements.flatMap((node): readonly Member[] => {
    if (ts.isFunctionDeclaration(node)) {
      const name = node.name?.text ?? "";

      return [{ name, label: `${name}(${node.parameters.map((parameter) => parameter.getText(source)).join(", ")})`, type: "", default: "" }];
    }

    return ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((declaration) => {
          const name = declaration.name.getText(source);
          const value = declaration.initializer?.getText(source) ?? "";

          return { name, label: name, type: "", default: LITERAL.test(value) ? formatCode(value) : "" };
        })
      : [];
  });

  return [{ name: basename(path), file: path, signature: null, members }];
};

const DIFFERENT = Symbol("different defaults");

/** TypeScript alone knows all ways in which `export type` can take away the value of a name, so this lets it compile a use of each one. */
const findTypeOnly = (program: ts.Program, place: string, names: readonly string[]): ReadonlySet<string> => {
  const probe = `${place.replaceAll("\\", "/")}.wiki-check.ts`;
  const text = `import { ${names.map((name, index) => `${/^[\w$]+$/.test(name) ? name : JSON.stringify(name)} as use${index}`).join(", ")} } from ${JSON.stringify(`./${basename(place)}`)};\n${names.map((_, index) => `void use${index};`).join("\n")}\n`;
  const options = { ...program.getCompilerOptions(), allowImportingTsExtensions: true };
  const host = ts.createCompilerHost(options);
  const { fileExists, getSourceFile } = host;

  host.fileExists = (path) => path === probe || fileExists(path);
  host.getSourceFile = (path, version, ...rest) => (path === probe ? ts.createSourceFile(path, text, version, true) : (program.getSourceFile(path) ?? getSourceFile(path, version, ...rest)));

  const tried = ts.createProgram([probe], options, host);
  const source = tried.getSourceFile(probe);
  const mistakes = tried.getSemanticDiagnostics(source).filter(({ code }) => code === 1361 || code === 1362);

  return new Set(mistakes.map(({ start = 0 }) => names[text.slice(0, start).split("\n").length - 2] ?? ""));
};

/** The type without `undefined` as one of its choices. What a function returns is no choice of the type. */
const leaveUndefined = (type: ts.TypeNode): ts.TypeNode => {
  if (!ts.isUnionTypeNode(type)) return type;

  const left = type.types.filter(({ kind }) => kind !== ts.SyntaxKind.UndefinedKeyword);
  const [only] = left;

  // A function needs its brackets only next to another type.
  return left.length === type.types.length || !only ? type : left.length > 1 ? ts.factory.createUnionTypeNode(left) : ts.isParenthesizedTypeNode(only) ? only.type : only;
};

/** The sign `?` of a field or a parameter already says that it can be `undefined`. */
const removeUndefined: ts.TransformerFactory<ts.TypeNode> = (context) => (root) => {
  const visit = (node: ts.Node): ts.Node => {
    const inner = ts.visitEachChild(node, visit, context);

    if (ts.isPropertySignature(inner) && inner.questionToken && inner.type) return ts.factory.updatePropertySignature(inner, inner.modifiers, inner.name, inner.questionToken, leaveUndefined(inner.type));
    if (ts.isParameter(inner) && inner.questionToken && inner.type) return ts.factory.updateParameterDeclaration(inner, inner.modifiers, inner.dotDotDotToken, inner.name, inner.questionToken, leaveUndefined(inner.type), inner.initializer);

    return inner;
  };

  return visit(root) as ts.TypeNode;
};

/** The exports of a TypeScript file, and the types that they name. */
const readExports = (files: Files, root: string, path: string): readonly Entry[] => {
  getFile(files, path);

  const place = resolve(root, path);
  const config = ts.findConfigFile(dirname(place), ts.sys.fileExists);
  const options = config ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, dirname(config)).options : {};
  const program = ts.createProgram([place], { ...options, noEmit: true, strict: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(place);
  const module = source && checker.getSymbolAtLocation(source);

  if (!source || !module) throw new Error(`${path} has no exports`);

  const format = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
  const entries = new Map<string, Entry>();
  const queue: { readonly name: string; readonly symbol: ts.Symbol }[] = [];
  const defaults = new Map<ts.Symbol, string | typeof DIFFERENT>();
  const isOwn = (declaration: ts.Declaration | undefined) => declaration !== undefined && !declaration.getSourceFile().fileName.includes("/node_modules/");
  const findPath = (symbol: ts.Symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? place;

    return posix.relative(resolve(root).replaceAll("\\", "/"), file.replaceAll("\\", "/"));
  };
  const printer = ts.createPrinter({ removeComments: true });
  // The compiler adds parts that nobody wrote, and other versions of it add other ones.
  const clean = (text: string) => text.replaceAll("<ArrayBufferLike>", "").replaceAll(/[,;] \}/g, " }").replace(/(\?: [^;,(){}]+?) \| undefined(?=[;,)])/g, "$1");
  const showType = (type: ts.Type) => clean(checker.typeToString(type, source, format));
  const listChoices = (type: ts.Type) => (type.isUnion() ? type.types : [type]).filter(({ flags }) => !(flags & ts.TypeFlags.Undefined));
  const isSameType = (a: ts.Type, b: ts.Type) => {
    const own = new Set(listChoices(a));

    return own.size === listChoices(b).length && listChoices(b).every((type) => own.has(type));
  };
  /** The type of an optional field. The word `optional` already says that it can be `undefined`, and `null` is another value. */
  const showOptional = (type: ts.Type) => {
    const node = checker.typeToTypeNode(type, source, undefined);

    if (!node || !ts.isUnionTypeNode(node)) return showType(type);

    const text = showType(type).replace(/ \| undefined$/, "");

    // A function needs its brackets only next to another type.
    return node.types.length === 2 && /^\(.*\)$/s.test(text) && node.types.some(ts.isParenthesizedTypeNode) ? text.slice(1, -1) : text;
  };
  const findWrittenType = (field: ts.Symbol, isOptional: boolean) => {
    const [declaration] = field.declarations ?? [];

    if (!declaration || !isOwn(declaration) || !ts.isPropertySignature(declaration) || !declaration.type) return undefined;
    // `Box<number>` has the field `data: T`, and it is a number there.
    if (!isSameType(checker.getTypeFromTypeNode(declaration.type), checker.getTypeOfSymbolAtLocation(field, source))) return undefined;

    const { transformed: [written = declaration.type] } = ts.transform(declaration.type, [removeUndefined]);

    return printer.printNode(ts.EmitHint.Unspecified, isOptional ? leaveUndefined(written) : written, declaration.getSourceFile()).replaceAll(/[,;] \}/g, " }").replace(/^\s*\|\s*/, "");
  };

  /** Users cannot reach the private members of a class. */
  const isVisible = ({ name, declarations = [] }: ts.Symbol) =>
    !name.startsWith("__#") && !declarations.some((declaration) => ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));

  const readFields = (type: ts.Type): readonly Member[] =>
    type.getProperties().filter(isVisible).map((field) => {
      const isOptional = (field.flags & ts.SymbolFlags.Optional) !== 0;
      const fieldType = checker.getTypeOfSymbolAtLocation(field, source);
      const known = field.declarations?.map((declaration) => defaults.get(checker.getSymbolAtLocation((declaration as ts.PropertySignature).name) ?? field)).find((value) => value !== undefined);

      return {
        ...{ name: field.name, label: field.name, default: known === DIFFERENT ? "differs" : formatCode(known ?? "") },
        type: `${formatCode(findWrittenType(field, isOptional) ?? (isOptional ? showOptional(fieldType) : showType(fieldType)))}${isOptional ? ", optional" : ""}`,
      };
    });

  /** Reads `({ port = 8234 }: Options)` as the default of `Options.port`. */
  const noteDefaults = (parameter: ts.ParameterDeclaration) => {
    if (!ts.isObjectBindingPattern(parameter.name)) return;

    const type = checker.getTypeAtLocation(parameter);

    for (const element of parameter.name.elements) {
      const field = type.getProperty((element.propertyName ?? element.name).getText());

      if (!field || !element.initializer) continue;

      const value = ts.isIdentifier(element.initializer) ? checker.getSymbolAtLocation(element.initializer)?.valueDeclaration : undefined;

      const text = (value && ts.isVariableDeclaration(value) ? value.initializer : element.initializer)?.getText() ?? "";
      const before = defaults.get(field);

      // Two functions can give the same field other defaults, and the type has one row for it.
      defaults.set(field, before === undefined || before === text ? text : DIFFERENT);
    }
  };

  /** Adds the types of this repository that a signature or a field names. */
  const followTypes = (node: ts.Node) => {
    if (ts.isTypeReferenceNode(node)) {
      const found = checker.getSymbolAtLocation(node.typeName);
      const symbol = found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;

      if (symbol && isOwn(symbol.declarations?.[0]) && !(symbol.flags & ts.SymbolFlags.TypeParameter)) queue.push({ name: symbol.name, symbol });
    }
    ts.forEachChild(node, followTypes);
  };

  /** `new Timer(limit: number)`, the static members and then the others. */
  const readClass = (name: string, symbol: ts.Symbol): readonly Member[] => {
    const type = checker.getTypeOfSymbolAtLocation(symbol, source);

    for (const declaration of symbol.declarations ?? []) {
      if (!ts.isClassDeclaration(declaration)) continue;
      for (const member of declaration.members) if (!(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))) ts.forEachChild(member, (node) => (ts.isBlock(node) ? undefined : followTypes(node)));
    }

    const isAbstract = symbol.declarations?.some((declaration) => ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract);
    // Nobody outside can call `new` on the others.
    const constructors = isAbstract ? [] : type.getConstructSignatures().filter(({ declaration }) => !declaration || !(ts.getCombinedModifierFlags(declaration as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)));

    const showConstructor = (signature: ts.Signature) => {
      const whole = checker.signatureToString(signature, source, format | ts.TypeFormatFlags.WriteArrowStyleSignature);
      const end = ` => ${checker.typeToString(signature.getReturnType(), source, format)}`;

      // A parameter can have an arrow too, so only the known end goes away.
      if (!whole.endsWith(end)) throw new Error(`wiki-check cannot read the constructor of ${name}: ${whole}`);

      return `new ${name}${clean(whole.slice(0, -end.length))}`;
    };

    return [
      ...constructors.map((signature) => ({ name: "constructor", label: showConstructor(signature), type: "", default: "" })),
      ...readFields(type).filter((member) => member.name !== "prototype").map((member) => ({ ...member, label: `${name}.${member.name}` })),
      ...readFields(checker.getDeclaredTypeOfSymbol(symbol)),
    ];
  };

  const readEnum = (symbol: ts.Symbol): readonly Member[] =>
    [...(symbol.exports?.values() ?? [])].flatMap((member) => {
      const [declaration] = member.declarations ?? [];
      const value = declaration && ts.isEnumMember(declaration) ? checker.getConstantValue(declaration) : undefined;

      return [{ name: member.name, label: member.name, type: "", default: formatCode(value === undefined ? "" : JSON.stringify(value)) }];
    });

  const readFunction = (name: string, file: string, type: ts.Type) => {
    const signatures = type.getCallSignatures();

    for (const { declaration } of signatures) {
      if (!declaration || !isOwn(declaration)) continue;
      for (const parameter of declaration.parameters) {
        if (!ts.isParameter(parameter)) continue;
        noteDefaults(parameter);
        if (parameter.type) followTypes(parameter.type);
      }
      if (declaration.type && ts.isTypeNode(declaration.type)) followTypes(declaration.type);
    }

    entries.set(name, { name, file, members: [], signature: signatures.map((signature) => `${name}${clean(checker.signatureToString(signature, source, format))}`).join("\n") });
    for (const signature of signatures) {
      for (const parameter of signature.getParameters()) {
        const own = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(parameter, source));

        // A type without a name has no section of its own, so its fields belong to the function.
        if (own.aliasSymbol || own.symbol?.name !== "__type" || own.getCallSignatures().length > 0 || own.getProperties().length === 0 || !isOwn(own.symbol.declarations?.[0])) continue;

        const label = `${name}.${parameter.name.startsWith("__") ? "options" : parameter.name}`;

        for (const declaration of own.symbol.declarations ?? []) followTypes(declaration);
        entries.set(label, { name: label, file, signature: null, members: readFields(own) });
      }
    }
  };

  const exported = new Map(checker.getExportsOfModule(module).map((item) => [item.name, item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item]));

  // `export type { Timer }` of a class gives its type, and nobody can make a new one with it.
  const typeOnly = findTypeOnly(program, place, [...exported].filter(([, { flags }]) => flags & ts.SymbolFlags.Value).map(([name]) => name));

  for (const [name, symbol] of exported) queue.push({ name, symbol });

  // The functions come first, because they hold the defaults of the types.
  const types: typeof queue = [];

  for (let next = queue.shift(); next; next = queue.shift()) {
    const { name, symbol } = next;
    const file = findPath(symbol);

    if (!(symbol.flags & ts.SymbolFlags.Value) || typeOnly.has(name)) {
      if (types.some((other) => other.symbol === symbol && (other.name === name || !exported.has(name)))) continue;
      types.push(next);
      for (const declaration of symbol.declarations ?? []) followTypes(declaration);
      continue;
    }
    if (entries.has(name)) continue;

    const type = checker.getTypeOfSymbolAtLocation(symbol, source);

    if (type.getCallSignatures().length > 0) readFunction(name, file, type);
    else if (symbol.flags & ts.SymbolFlags.Class) entries.set(name, { name, file, signature: null, members: readClass(name, symbol) });
    else if (symbol.flags & ts.SymbolFlags.Enum) entries.set(name, { name, file, signature: null, members: readEnum(symbol) });
    else if (symbol.flags & ts.SymbolFlags.ValueModule) throw new Error(`${path} exports the namespace ${name}, and wiki-check cannot describe one. Export its parts.`);
    else entries.set(name, { name, file, members: [], signature: `${name}: ${showType(type)}` });
  }

  for (const { name, symbol } of types) {
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    const isTable = !type.isUnion() && (type.flags & ts.TypeFlags.Object) !== 0 && type.getCallSignatures().length === 0 && type.getProperties().length > 0 && !checker.isArrayType(type);
    const declaration = symbol.declarations?.[0];
    // A file can export a type under another name than its own.
    const showDeclaration = (node: ts.Declaration) => {
      const own = ts.getNameOfDeclaration(node);
      const at = (own?.getStart() ?? 0) - node.getStart();

      return (own ? `${node.getText().slice(0, at)}${name}${node.getText().slice(at + own.getText().length)}` : node.getText()).replace(/^export\s+/, "");
    };

    entries.set(name, {
      ...{ name, file: findPath(symbol), members: isTable ? readFields(type) : [] },
      signature: isTable || !declaration ? null : showDeclaration(declaration),
    });
  }

  return [...entries.values()];
};

/** Runs a program that `wiki.json` names. A page of the wiki can never name one, because anyone can edit some wikis. */
const run = (command: readonly string[], root: string) => {
  const { stdout, stderr, success } = Bun.spawnSync([...command], { cwd: root, env: { ...process.env, NO_COLOR: "1", COLUMNS: "100" } });

  return { stdout: stdout.toString().replaceAll("\r\n", "\n"), stderr: stderr.toString().replaceAll("\r\n", "\n"), success };
};

const readCommand = (words: readonly string[], name: string, root: string): Command => {
  const { stdout, stderr } = run(words, root);
  const usage = (stdout.trim() || stderr.trim()).replace(/[ \t]+$/gm, "");

  if (!/usage/i.test(usage)) throw new Error(`${words.join(" ")} prints no usage text:\n${usage}`);

  return { name, usage };
};

type Answer = { readonly name: string; readonly file: string; readonly members: readonly { readonly name: string; readonly label?: string; readonly type?: string; readonly default?: string; readonly isRequired?: boolean }[] };

/** The answer of a program that lists its parts as JSON, for a surface that this package cannot read. */
const readInventory = (command: readonly string[], root: string): readonly Entry[] => {
  const { stdout, stderr, success } = run(command, root);

  if (!success) throw new Error(`${command.join(" ")} failed:\n${stderr}`);

  return (JSON.parse(stdout) as readonly Answer[]).map(({ name, file, members }) => ({
    ...{ name, file, signature: null },
    members: members.map((member) => ({ name: member.name, label: member.label ?? member.name, type: `${formatCode(member.type ?? "")}${member.isRequired ? ", required" : ""}`, default: formatCode(member.default ?? "") })),
  }));
};

export type Api = { readonly entries: readonly Entry[]; readonly commands: readonly Command[] };

export const readApi = (root: string, files: readonly SourceFile[], sources: readonly ApiSource[]): Api => {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const entries: Entry[] = [];
  const commands: Command[] = [];

  for (const source of sources) {
    if ("qml" in source) entries.push(...readQmlFolder(byPath, source.qml));
    else if ("script" in source) entries.push(...readScript(byPath, source.script));
    else if ("exports" in source) entries.push(...readExports(byPath, root, source.exports));
    else if ("command" in source) commands.push(readCommand(source.command, source.name, root));
    else entries.push(...readInventory(source.inventory, root));
  }

  return { entries, commands };
};
