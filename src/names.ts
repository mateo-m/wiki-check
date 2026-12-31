import ts from "typescript";

import type { Api } from "./api.js";
import { type QmlMember, type QmlObject, parseQml } from "./qml.js";

/** The names that a piece of JavaScript takes from outside, and the first member that it reads from each one. */
type Free = { readonly names: ReadonlySet<string>; readonly members: ReadonlySet<string> };

/** Qt gives these to a handler that is not a function. */
const EVENT_NAMES = new Set(["mouse", "wheel", "event", "drag", "drop", "gesture", "touchPoints", "pinch", "close", "messageObject"]);
/** Qt reads the inside of these itself, so nobody can add a property there. */
const CLOSED_TYPES = new Set(["Component", "Connections", "ListElement", "PropertyChanges", "AnchorChanges", "ParentChange"]);

const hasMistake = (source: ts.SourceFile) => ((source as unknown as { readonly parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0) > 0;
const parse = (code: string) => ts.createSourceFile("example.ts", code, ts.ScriptTarget.ESNext, true);

const listFree = (source: ts.SourceFile): Free => {
  const declared = new Set(["arguments", "undefined"]);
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

  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node)) return;

    const { name } = node as { readonly name?: ts.Node };

    if (name && ts.isIdentifier(name) && (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isImportClause(node) || ts.isNamespaceImport(node) || ts.isImportSpecifier(node))) declared.add(name.text);
    else if (ts.isIdentifier(node) && isReference(node)) {
      names.add(node.text);
      if (ts.isPropertyAccessExpression(node.parent)) members.add(`${node.text}.${node.parent.name.text}`);
    }
    ts.forEachChild(node, visit);
  };

  visit(source);

  const isFree = (name: string) => !declared.has(name.split(".")[0] ?? "");

  return { names: new Set([...names].filter(isFree)), members: new Set([...members].filter(isFree)) };
};

const NOTHING: Free = { names: new Set(), members: new Set() };

const readMember = ({ kind, name, value, tokens }: QmlMember, text: string, given: ReadonlySet<string>): Free => {
  if (kind === "method") return listFree(parse(text.slice(tokens[0]?.start, tokens.at(-1)?.end)));
  if (!value || (kind !== "binding" && kind !== "property")) return NOTHING;

  const expression = parse(`(${value})`);
  const free = listFree(hasMistake(expression) ? parse(value) : expression);

  if (!/(?:^|\.)on\p{Lu}/u.test(name)) return free;

  const isKnown = (item: string) => !given.has(item.split(".")[0] ?? "");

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
  const given = new Set([...EVENT_NAMES, ...entries.flatMap(({ members }) => members.filter(({ kind }) => kind === "signal").flatMap(({ label }) => (/\((.*)\)/.exec(label)?.[1] ?? "").split(",").map(readParameter)))]);

  const collectSignals = ({ members }: QmlObject) => {
    for (const { kind, parameters = [], child } of members) {
      if (kind === "signal") for (const parameter of parameters) given.add(readParameter(parameter));
      if (child) collectSignals(child);
    }
  };

  const visit = ({ type, open, members }: QmlObject): Free => {
    const names = new Set<string>();
    const chains = new Set<string>();

    for (const member of members) {
      const free = member.child ? visit(member.child) : readMember(member, text, given);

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

/** Adds a function to a script that checks its names, and in a worker the check itself. */
export const addScriptCheck = (code: string, place: string, external: readonly string[], kind: "script" | "module" | "worker"): string => {
  const probes = createProbes(place, listFree(parse(code.replace(/^[ \t]*\.(?:pragma|import)\b.*$/gm, ""))), [...external, ...[...code.matchAll(/^\s*\.import\s+.*\bas\s+(\w+)/gm)].map(([, name = ""]) => name)]);
  const check = `function wikiCheck() { ${probes} }`;

  return `${code.trimEnd()}\n${kind === "module" ? "export " : ""}${check}${kind === "worker" ? " wikiCheck();" : ""}\n`;
};
