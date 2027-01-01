import { basename, posix } from "node:path";

import type { Reference } from "./scopes.js";
import { type CodeFile, type CodeSymbol, DEFAULT_IMPORT } from "./symbols.js";

export const group = <T>(items: readonly T[], listKeys: (item: T) => Iterable<string>) => {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    for (const key of new Set(listKeys(item))) {
      const list = groups.get(key);

      if (list) list.push(item);
      else groups.set(key, [item]);
    }
  }

  return groups;
};

export const removeCount = (name: string) => name.replace(/:\d+(?=\.|$)/g, "");
export const getOwnName = ({ id }: CodeSymbol) => removeCount(id.split("#")[1] ?? "");
export const getLast = (name: string) => name.split(".").at(-1) ?? name;

const getStem = (path: string) => basename(path).replace(/(?<=.)\.[^.]*$/, "");

const ENDINGS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json", ".qml", ".py"];

/** Finds the files that a piece of code means, such as `./limit.js` for `limit.ts` beside it. */
const createResolver = (paths: ReadonlySet<string>) => {
  // `import "./clock"` and `from . import clock` can mean the index file in a folder.
  const byStem = group([...paths], (path) => [getStem(path), ...(/^(?:index|__init__)$/.test(getStem(path)) ? [basename(posix.dirname(path))] : [])]);

  return (from: string, text: string): readonly string[] => {
    const place = posix.join(posix.dirname(from), text);
    const places = [place, place.replace(/\.([cm]?)js(x?)$/, ".$1ts$2"), place.replace(/\.js$/, ".tsx")];
    // A word such as `Hand` has no place, and neither does the name of a package.
    const exact = /[./]/.test(text) ? [...places.flatMap((start) => ENDINGS.map((ending) => `${start}${ending}`)), ...ENDINGS.map((ending) => posix.join(place, `index${ending}`))].find((path) => paths.has(path)) : undefined;

    return exact === undefined ? (byStem.get(getStem(text)) ?? []) : [exact];
  };
};

/** Adds the files whose names a file gives to others with `export *`. */
const addPassed = (uses: readonly string[], passes: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> => {
  const all = new Set(uses);

  // The loop also reaches the files that it adds.
  for (const path of all) for (const other of passes.get(path) ?? []) all.add(other);

  return all;
};

/** One part that gives a name to several values, such as `const { a, b } = c`. */
const LIST = /^[{[]/;

/** The names in `{ a, b: [c] }`, or the last one in `Clock.start`. */
const listNames = (symbol: CodeSymbol): readonly string[] => {
  const name = getOwnName(symbol);

  return LIST.test(name) ? (name.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []) : [getLast(name) || getStem(symbol.file)];
};

const declared = new WeakMap<CodeFile, ReadonlyMap<string, readonly CodeSymbol[]>>();

/** The eval asks this again after each change, and nearly all files are still the same. */
const findDeclared = (file: CodeFile, name: string) => {
  const names = declared.get(file) ?? group(file.symbols.filter(({ isDeclared }) => isDeclared), (symbol) => [getOwnName(symbol)]);

  declared.set(file, names);

  return names.get(name) ?? [];
};

/** Only the root of a QML file has names that other files can use. */
const isShared = (symbol: CodeSymbol) => !getOwnName(symbol).includes(".");

export type References = {
  /** The parts that one part uses, as far as the code says it. */
  readonly list: (symbol: CodeSymbol) => readonly CodeSymbol[];
  /** Also the parts that only have a name that is a word of this part. */
  readonly listPossible: (symbol: CodeSymbol) => readonly CodeSymbol[];
};

export const createReferences = (code: readonly CodeFile[]): References => {
  const files = new Map(code.map((file) => [file.path, file]));
  const resolve = createResolver(new Set(files.keys()));
  const passes = new Map(code.map(({ path, passes: own = [] }) => [path, own.flatMap((text) => resolve(path, text))]));
  const uses = new Map(code.map((file) => [file.path, addPassed([...file.uses].flatMap((text) => resolve(file.path, text)), passes)]));
  const byName = group(
    code.flatMap(({ symbols }) => symbols).filter(({ isDeclared, isDefault }) => isDeclared || isDefault),
    (symbol) => [...listNames(symbol), ...(symbol.isDefault ? [DEFAULT_IMPORT] : [])],
  );
  const types = group(code.filter(({ path }) => path.endsWith(".qml")), ({ path }) => [getStem(path)]);

  const find = (name: string, isWanted: (symbol: CodeSymbol) => boolean) => (byName.get(getLast(name)) ?? []).filter(isWanted);

  /** A member of a type can come from the type that it extends. */
  const findInType = (type: string, name: string, own: CodeFile): readonly CodeSymbol[] => {
    const inside = findDeclared(own, name === "" ? type : `${type}.${name}`);

    if (inside.length > 0) return inside;

    const seen = new Set<CodeFile>();

    for (let next = types.get(type) ?? []; next.length > 0; next = next.flatMap(({ base = "" }) => types.get(base) ?? []).filter((file) => !seen.has(file))) {
      const found = next.flatMap((file) => findDeclared(file, name).filter(({ id }) => name !== "" || id === file.path));

      if (found.length > 0) return found;
      for (const file of next) seen.add(file);
    }

    return [];
  };

  const follow = (reference: Reference, file: CodeFile): readonly CodeSymbol[] => {
    const { kind, name } = reference;

    if (kind === "own") return find(name, (symbol) => symbol.file === file.path && (getOwnName(symbol) === name || LIST.test(getOwnName(symbol))));
    if (kind === "type") return findInType(reference.type, name, file);
    if (kind === "file") {
      const targets = addPassed(resolve(file.path, reference.file), passes);

      return name === "" ? [...targets].flatMap((path) => files.get(path)?.symbols.filter((symbol) => symbol.id === path && symbol.isDeclared) ?? []) : find(name, (symbol) => targets.has(symbol.file) && isShared(symbol));
    }

    const isQml = file.path.endsWith(".qml");

    // Only QML has values of other files that the code uses without an import. A word such as `delete` alone does not say whose member it is.
    return find(name, (symbol) => (symbol.file === file.path ? isQml || !isShared(symbol) : isQml && symbol.file.endsWith(".qml") && isShared(symbol) && uses.get(file.path)?.has(symbol.file) === true));
  };

  // A class is also its members.
  const listMembers = ({ id, file }: CodeSymbol) => (file.endsWith(".qml") || !id.includes("#") ? [] : (files.get(file)?.symbols.filter((other) => other.id.startsWith(`${id}.`)) ?? []));

  return {
    list: (symbol) => {
      const file = files.get(symbol.file);

      return file ? [...new Set([...listMembers(symbol), ...symbol.references.flatMap((reference) => follow(reference, file))])].filter((other) => other !== symbol) : [];
    },
    listPossible: (symbol) => [
      ...listMembers(symbol),
      ...[...symbol.words].flatMap((word) => (byName.get(word) ?? []).filter((other) => other.id !== symbol.id && (other.file === symbol.file || (isShared(other) && uses.get(symbol.file)?.has(other.file))))),
    ],
  };
};
