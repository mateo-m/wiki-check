import ts from "typescript";

import type { Api } from "./api.js";
import { type QmlMember, type QmlObject, listMembers, parseQml } from "./qml.js";

/** The names that a piece of JavaScript takes from outside, and the first member that it reads from each one. */
type Free = { readonly names: ReadonlySet<string>; readonly members: ReadonlySet<string> };

/** The names that the signals of Qt's own types give to a handler that is not a function. */
const MOUSE = { clicked: ["mouse"], doubleClicked: ["mouse"], pressAndHold: ["mouse"], pressed: ["mouse"], released: ["mouse"], positionChanged: ["mouse"], wheel: ["wheel"] };
const TOUCH = { pressed: ["touchPoints"], released: ["touchPoints"], updated: ["touchPoints"], touchUpdated: ["touchPoints"], canceled: ["touchPoints"], gestureStarted: ["gesture"] };
const PINCH = { pinchStarted: ["pinch"], pinchUpdated: ["pinch"], pinchFinished: ["pinch"], smartZoom: ["pinch"] };
const DROP = { entered: ["drag"], positionChanged: ["drag"], dropped: ["drop"] };
const LINK = { linkActivated: ["link"], linkHovered: ["link"] };
const ITEMS = { itemAdded: ["index", "item"], itemRemoved: ["index", "item"] };
const WINDOW = { closing: ["close"] };
const WORKER = { message: ["messageObject"] };
const BUILT_IN: ReadonlyMap<string, Readonly<Record<string, readonly string[]>>> = new Map(
  Object.entries({ MouseArea: MOUSE, MultiPointTouchArea: TOUCH, PinchArea: PINCH, DropArea: DROP, Text: LINK, TextEdit: LINK, Label: LINK, TextArea: LINK, Repeater: ITEMS, Instantiator: ITEMS, Window: WINDOW, ApplicationWindow: WINDOW, WorkerScript: WORKER }),
);
/** Qt reads the inside of these itself, so nobody can add a property there. */
export const CLOSED_TYPES = new Set(["Component", "Connections", "ListElement", "PropertyChanges", "AnchorChanges", "ParentChange"]);

const hasMistake = (source: ts.SourceFile) => ((source as unknown as { readonly parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0) > 0;
export const parse = (code: string) => ts.createSourceFile("example.ts", code, ts.ScriptTarget.ESNext, true);

/** Knows what each name in one piece of code stands for, without the types of any library. */
const createProgram = (source: ts.SourceFile) =>
  ts.createProgram([source.fileName], { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext }, {
    ...{ getSourceFile: (path) => (path === source.fileName ? source : undefined), fileExists: (path) => path === source.fileName, readFile: () => undefined },
    ...{ getDefaultLibFileName: () => "", getCurrentDirectory: () => "", getCanonicalFileName: (path) => path, useCaseSensitiveFileNames: () => true },
    ...{ getNewLine: () => "\n", writeFile: () => undefined },
  });

const listFree = (source: ts.SourceFile): Free => {
  const checker = createProgram(source).getTypeChecker();
  const names = new Set<string>();
  const members = new Set<string>();

  const isReference = (node: ts.Identifier) => {
    const { parent } = node;

    if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
    if (ts.isPropertyAssignment(parent) || ts.isBindingElement(parent)) return parent.initializer === node;
    // Code asks with typeof whether a name exists.
    if (ts.isTypeOfExpression(parent) || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;

    return !((ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isAccessor(parent)) && parent.name === node) && !ts.isImportSpecifier(parent) && !ts.isExportSpecifier(parent);
  };

  const isDeclared = (node: ts.Identifier) => (ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)) !== undefined;

  const visit = (node: ts.Node) => {
    // `class A extends B` needs the value `B`.
    if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent) && node.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(node.parent.parent)) return visit(node.expression);
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && isReference(node) && !isDeclared(node)) {
      names.add(node.text);
      if (ts.isPropertyAccessExpression(node.parent)) members.add(`${node.text}.${node.parent.name.text}`);
    }
    ts.forEachChild(node, visit);
  };

  visit(source);

  return { names, members };
};

const NOTHING: Free = { names: new Set(), members: new Set() };

/** `int count` of a signal has the name `count`. */
const readParameter = (parameter: string) => /([\w$]+)\s*(?::.*)?$/.exec(parameter)?.[1] ?? parameter;

/** What a handler can belong to in one example. */
type Scope = { readonly ids: ReadonlyMap<string, QmlObject>; readonly entries: Api["entries"]; /** The parameters of all signals with the same name. */ readonly signals: ReadonlyMap<string, readonly string[]> };

export const getTypeName = (type: string) => type.split(".").at(-1) ?? type;

/** The parameters of a signal of an object. For a type that only Qt knows, these are the names that any type could give. */
const listParameters = (object: QmlObject, signal: string, scope: Scope, parent?: QmlObject): readonly string[] => {
  const type = getTypeName(object.type);

  if (type === "Connections") {
    const target = object.members.find(({ kind, name }) => kind === "binding" && name === "target")?.value;
    const owner = target === undefined ? parent : scope.ids.get(target);

    if (owner && owner !== object) return listParameters(owner, signal, scope);
  }

  const own = object.members.find(({ kind, name }) => kind === "signal" && name === signal);

  if (own) return (own.parameters ?? []).map(readParameter);

  const known = scope.entries.find(({ name }) => name === type)?.members.find(({ kind, name }) => kind === "signal" && name === signal);

  if (known) return readLabel(known.label);

  const given = BUILT_IN.get(type);

  if (given) return Object.hasOwn(given, signal) ? (given[signal] ?? []) : [];

  return [...[...BUILT_IN.values()].flatMap((names) => (Object.hasOwn(names, signal) ? (names[signal] ?? []) : [])), ...(scope.signals.get(signal) ?? [])];
};

/** The parameters in `moved(int x, int y)`. */
const readLabel = (label: string) => (/\((.*)\)/.exec(label)?.[1] ?? "").split(",").map((parameter) => readParameter(parameter.trim()));

/** The names that the signal behind `onClicked` or `Keys.onPressed` gives to its handler. */
const listGiven = (object: QmlObject, handler: string, scope: Scope, parent?: QmlObject): readonly string[] => {
  const [, owner = "", first, rest = ""] = /^(?:(.+)\.)?on(\p{Lu})([^.]*)$/u.exec(handler) ?? [];

  if (first === undefined) return [];
  if (owner !== "") return getTypeName(owner) === "Keys" ? ["event"] : [];

  return listParameters(object, `${first.toLowerCase()}${rest}`, scope, parent);
};

/** A function takes only the names that it lists itself. */
const isFunction = ({ statements: [first] }: ts.SourceFile) => {
  if (!first || !ts.isExpressionStatement(first)) return false;

  let inside = first.expression;

  while (ts.isParenthesizedExpression(inside)) inside = inside.expression;

  return ts.isFunctionExpression(inside) || ts.isArrowFunction(inside);
};

/** A value is an expression or, in a handler, a list of statements. */
export const parseValue = (value: string) => {
  const expression = parse(`(${value})`);

  return hasMistake(expression) ? parse(value) : expression;
};

const readMember = (object: QmlObject, { kind, name, value, tokens }: QmlMember, text: string, scope: Scope, parent?: QmlObject): Free => {
  if (kind === "method") return listFree(parse(text.slice(tokens[0]?.start, tokens.at(-1)?.end)));
  if (!value || (kind !== "binding" && kind !== "property")) return NOTHING;

  const source = parseValue(value);
  const free = listFree(source);
  const given = isFunction(source) ? [] : listGiven(object, name, scope, parent);
  const isKnown = (item: string) => !given.includes(item.split(".")[0] ?? "");

  return { names: new Set([...free.names].filter(isKnown)), members: new Set([...free.members].filter(isKnown)) };
};

const createProbes = (place: string, { names, members }: Free, external: readonly string[]) => {
  const isAllowed = (name: string) => external.some((item) => item === name || item === `${name.split(".")[0]}.*`);
  const warn = (text: string) => `console.warn(${JSON.stringify(`EXAMPLE ${place}: ${text}`)})`;

  return [
    ...[...names].filter((name) => !isAllowed(name)).map((name) => `try { ${name}; } catch (e) { ${warn(`${name} is not defined`)}; }`),
    ...[...members].filter((name) => !isAllowed(name)).map((name) => {
      const [owner = "", member = ""] = name.split(".");

      // `root.Window.window` uses the type `Window`, and `root` does not list it.
      if (/^\P{Lu}/u.test(owner) && /^\p{Lu}/u.test(member)) return `try { ${member}; } catch (e) { ${warn(`${member} is not defined`)}; }`;

      // Only an object of Qt always shows it as `Type(0x…)` and has all its members from the start.
      return `try { if (/^\\w+\\(0x/.test(String(${owner})) && !(${JSON.stringify(member)} in ${owner})) ${warn(`${owner} has no ${member}`)}; } catch (e) {}`;
    }),
  ].join(" ");
};

/** Adds a check of all names to each object, because most code of an example runs later or never. The lines stay the same. */
export const addNameChecks = (text: string, place: string, { entries }: Api, external: readonly string[]): string => {
  const { root } = parseQml(text);
  const places: { readonly at: number; readonly code: string }[] = [];
  const signals = new Map<string, readonly string[]>();
  const ids = new Map<string, QmlObject>();
  const addSignal = (name: string, parameters: readonly string[]) => signals.set(name, [...(signals.get(name) ?? []), ...parameters]);

  for (const { kind, name, label } of entries.flatMap(({ members }) => members)) if (kind === "signal") addSignal(name, readLabel(label));

  const collect = (object: QmlObject) => {
    if (object.id) ids.set(object.id, object);
    for (const { kind, name, parameters = [], child } of listMembers(object)) {
      if (kind === "signal") addSignal(name, parameters.map(readParameter));
      if (child) collect(child);
    }
  };

  const visit = (object: QmlObject, parent?: QmlObject): Free => {
    const { type, open } = object;
    const names = new Set<string>();
    const chains = new Set<string>();

    for (const member of listMembers(object)) {
      const free = member.child ? visit(member.child, object) : readMember(object, member, text, { ids, entries, signals }, parent);

      for (const name of free.names) names.add(name);
      for (const name of free.members) chains.add(name);
    }

    const all = { names, members: chains };

    // The object around it has the same names.
    if (CLOSED_TYPES.has(getTypeName(type))) return type.endsWith("Component") ? NOTHING : all;
    if (names.size > 0) places.push({ at: open, code: ` property var wikiCheck${places.length}: (function () { ${createProbes(place, all, external)} })();` });

    return NOTHING;
  };

  if (!root) return text;
  collect(root);
  visit(root);

  return places.sort((a, b) => b.at - a.at).reduce((result, { at, code }) => `${result.slice(0, at)}${code}${result.slice(at)}`, text);
};

/** Adds a function to a script that checks its names. A worker runs it, and then tells the page that it did. */
export const addScriptCheck = (code: string, place: string, external: readonly string[], kind: "script" | "module" | "worker"): string => {
  const probes = createProbes(place, listFree(parse(code.replace(/^[ \t]*\.(?:pragma|import)\b.*$/gm, ""))), [...external, ...[...code.matchAll(/^\s*\.import\s+.*\bas\s+(\w+)/gm)].map(([, name = ""]) => name)]);
  const check = `function wikiCheck() { ${probes} }`;

  return `${code.trimEnd()}\n${kind === "module" ? "export " : ""}${check}${kind === "worker" ? " wikiCheck(); WorkerScript.sendMessage({ wikiCheck: true });" : ""}\n`;
};

const listObjects = (object: QmlObject): readonly QmlObject[] => [object, ...object.members.flatMap(({ child }) => (child ? listObjects(child) : []))];

/** "Duplicate identifier" and "Cannot redeclare block-scoped variable". */
const TWICE = new Set([2300, 2451]);

const isScriptRight = (source: ts.SourceFile) => !hasMistake(source) && !createProgram(source).getSemanticDiagnostics(source).some(({ code }) => TWICE.has(code));

/** What decides whether Qt opens a file: the code in it, and the names that an alias or a handler such as `onCountChanged` needs. */
const readNeeds = (text: string) => {
  const { root } = parseQml(text);
  const objects = root ? listObjects(root) : [];
  const members = objects.flatMap((object) => object.members);
  const scripts = members.flatMap(({ kind, value, tokens }) =>
    kind === "method" ? [parse(text.slice(tokens[0]?.start, tokens.at(-1)?.end))] : value && (kind === "binding" || kind === "property") ? [parseValue(value)] : [],
  );
  const names = [...objects.flatMap(({ id }) => id ?? []), ...members.flatMap(({ kind, name }) => (kind === "property" || kind === "signal" ? [name] : []))];
  const isNeeded = (name: string) => {
    const handler = `on${name.charAt(0).toUpperCase()}${name.slice(1)}`;

    return members.some((member) => member.name === handler || member.name === `${handler}Changed` || (member.type === "alias" && member.value?.split(".").includes(name)));
  };

  return { scripts, names, isNeeded };
};

/** Tells whether Qt still opens a file after a change of its code. It looks only for what a change of one word or one line can break. */
export const canStillOpen = (before: string, after: string): boolean => {
  const old = readNeeds(before);
  const now = readNeeds(after);
  // An alias often has the name of what it stands for, so a name can be there twice.
  const isGone = (name: string) => now.names.filter((other) => other === name).length < old.names.filter((other) => other === name).length;

  return (now.scripts.every(isScriptRight) || !old.scripts.every(isScriptRight)) && !old.names.some((name) => isGone(name) && now.isNeeded(name));
};
