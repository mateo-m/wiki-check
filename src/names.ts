import ts from "typescript";

import type { Api } from "./api.js";
import { type QmlMember, type QmlObject, parseQml } from "./qml.js";

/** The names that a piece of JavaScript takes from outside, and the first member that it reads from each one. */
type Free = { readonly names: ReadonlySet<string>; readonly members: ReadonlySet<string> };

/** The names that Qt gives to a handler that is not a function. */
const EVENT_NAMES: Readonly<Record<string, readonly string[]>> = {
  mouse: ["clicked", "doubleClicked", "pressAndHold", "pressed", "released", "positionChanged"],
  touchPoints: ["pressed", "released", "updated", "touchUpdated", "canceled"],
  pinch: ["pinchStarted", "pinchUpdated", "pinchFinished", "smartZoom"],
  drag: ["entered", "positionChanged"],
  link: ["linkActivated", "linkHovered"],
  index: ["itemAdded", "itemRemoved"],
  item: ["itemAdded", "itemRemoved"],
  ...{ drop: ["dropped"], wheel: ["wheel"], gesture: ["gestureStarted"], close: ["closing"], messageObject: ["message"] },
};
/** Qt reads the inside of these itself, so nobody can add a property there. */
const CLOSED_TYPES = new Set(["Component", "Connections", "ListElement", "PropertyChanges", "AnchorChanges", "ParentChange"]);

const hasMistake = (source: ts.SourceFile) => ((source as unknown as { readonly parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0) > 0;
const parse = (code: string) => ts.createSourceFile("example.ts", code, ts.ScriptTarget.ESNext, true);

/** Finds what each name in one piece of code stands for, without the types of any library. */
const createChecker = (source: ts.SourceFile) =>
  ts
    .createProgram([source.fileName], { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext }, {
      ...{ getSourceFile: (path) => (path === source.fileName ? source : undefined), fileExists: (path) => path === source.fileName, readFile: () => undefined },
      ...{ getDefaultLibFileName: () => "", getCurrentDirectory: () => "", getCanonicalFileName: (path) => path, useCaseSensitiveFileNames: () => true },
      ...{ getNewLine: () => "\n", writeFile: () => undefined },
    })
    .getTypeChecker();

const listFree = (source: ts.SourceFile): Free => {
  const checker = createChecker(source);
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

/** The names that the signal behind `onClicked` or `Keys.onPressed` gives to its handler. */
const listGiven = (handler: string, signals: ReadonlyMap<string, readonly string[]>): readonly string[] => {
  const [, first = "", rest = ""] = /(?:^|\.)on(\p{Lu})([^.]*)$/u.exec(handler) ?? [];
  const signal = `${first.toLowerCase()}${rest}`;

  return handler.startsWith("Keys.") ? ["event"] : [...Object.entries(EVENT_NAMES).flatMap(([name, owners]) => (owners.includes(signal) ? [name] : [])), ...(signals.get(signal) ?? [])];
};

const readMember = ({ kind, name, value, tokens }: QmlMember, text: string, signals: ReadonlyMap<string, readonly string[]>): Free => {
  if (kind === "method") return listFree(parse(text.slice(tokens[0]?.start, tokens.at(-1)?.end)));
  if (!value || (kind !== "binding" && kind !== "property")) return NOTHING;

  const expression = parse(`(${value})`);
  const free = listFree(hasMistake(expression) ? parse(value) : expression);

  const given = listGiven(name, signals);
  const isKnown = (item: string) => !given.includes(item.split(".")[0] ?? "");

  return { names: new Set([...free.names].filter(isKnown)), members: new Set([...free.members].filter(isKnown)) };
};

/** `int count` of a signal has the name `count`. */
const readParameter = (parameter: string) => /([\w$]+)\s*(?::.*)?$/.exec(parameter)?.[1] ?? parameter;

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
  const addSignal = (name: string, parameters: readonly string[]) => signals.set(name, [...(signals.get(name) ?? []), ...parameters.map(readParameter)]);

  for (const { kind, name, label } of entries.flatMap(({ members }) => members)) if (kind === "signal") addSignal(name, (/\((.*)\)/.exec(label)?.[1] ?? "").split(","));

  const collectSignals = ({ members }: QmlObject) => {
    for (const { kind, name, parameters = [], child } of members) {
      if (kind === "signal") addSignal(name, parameters);
      if (child) collectSignals(child);
    }
  };

  const visit = ({ type, open, members }: QmlObject): Free => {
    const names = new Set<string>();
    const chains = new Set<string>();

    for (const member of members) {
      const free = member.child ? visit(member.child) : readMember(member, text, signals);

      for (const name of free.names) names.add(name);
      for (const name of free.members) chains.add(name);
    }

    const all = { names, members: chains };

    // The object around it has the same names.
    if (CLOSED_TYPES.has(type.split(".").at(-1) ?? "")) return type.endsWith("Component") ? NOTHING : all;
    if (names.size > 0) places.push({ at: open, code: ` property var wikiCheck${places.length}: (function () { ${createProbes(place, all, external)} })();` });

    return NOTHING;
  };

  if (!root) return text;
  collectSignals(root);
  visit(root);

  return places.sort((a, b) => b.at - a.at).reduce((result, { at, code }) => `${result.slice(0, at)}${code}${result.slice(at)}`, text);
};

/** Adds a function to a script that checks its names. A worker runs it, and then tells the page that it did. */
export const addScriptCheck = (code: string, place: string, external: readonly string[], kind: "script" | "module" | "worker"): string => {
  const probes = createProbes(place, listFree(parse(code.replace(/^[ \t]*\.(?:pragma|import)\b.*$/gm, ""))), [...external, ...[...code.matchAll(/^\s*\.import\s+.*\bas\s+(\w+)/gm)].map(([, name = ""]) => name)]);
  const check = `function wikiCheck() { ${probes} }`;

  return `${code.trimEnd()}\n${kind === "module" ? "export " : ""}${check}${kind === "worker" ? " wikiCheck(); WorkerScript.sendMessage({ wikiCheck: true });" : ""}\n`;
};
