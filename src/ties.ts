import { basename, posix } from "node:path";

import { type Api, type Command, type Entry, showCode } from "./api.js";
import { readRepositoryLink } from "./compare.js";
import type { Config } from "./config.js";
import type { Section } from "./pages.js";
import { type Project, isLayoutPage, matchPart, matchPath } from "./project.js";
import { type CodeFile, type CodeSymbol, DEFAULT_IMPORT, quoteKey } from "./symbols.js";
import { tokenize } from "./tokens.js";
import { findCallProblem, readCall, readWords, splitCommands, splitWords } from "./usage.js";

/** Which code each section is about. */
export type Ties = {
  readonly symbols: ReadonlyMap<string, CodeSymbol>;
  /** The symbols of each section, by its key, and why each one is there. */
  readonly sections: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The other sections about code that uses these symbols, the nearest ones first. */
  readonly listFurther: (ids: readonly string[]) => readonly string[];
  readonly problems: readonly string[];
  /** The code words of each section that no rule could compare with the code. */
  readonly free: ReadonlyMap<string, readonly string[]>;
};

/** A word that more symbols contain says too little about what a section describes. */
const MOST_PLACES = 3;
const PLAIN_WORD = /^\p{Ll}+$/u;
const CHAIN = /^([A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$]*)*)(?:\([^]*\))?$/;
const LANGUAGE_NAMES = new Set([...Object.getOwnPropertyNames(globalThis), "true", "false", "null", "undefined", "NaN", "this", "async", "await", "function", "const", "let", "var", "class", "return", "import", "export", "default", "typeof", "new", "string", "number", "boolean", "object", "unknown", "never", "void", "any", "document", "window", "XMLHttpRequest"]);
const UNITS: readonly (readonly [RegExp, number])[] = [[/^\s*(?:seconds?|s)\b/, 1000], [/^\s*minutes?\b/, 60_000], [/^\s*hours?\b/, 3_600_000], [/^\s*(?:KB|kB)\b/, 1024], [/^\s*MB\b/, 1024 * 1024]];

type Finding = { readonly symbols: readonly CodeSymbol[]; readonly problem?: string; readonly isFree?: boolean };

const NOTHING: Finding = { symbols: [] };
const FREE: Finding = { symbols: [], isFree: true };

const createFinding = (symbols: readonly CodeSymbol[]): Finding => ({ symbols, isFree: symbols.length === 0 });

const group = <T>(items: readonly T[], listKeys: (item: T) => Iterable<string>) => {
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

const removeCount = (name: string) => name.replace(/:\d+(?=\.|$)/g, "");
const getOwnName = ({ id }: CodeSymbol) => removeCount(id.split("#")[1] ?? "");
/** The same words as a title and as a name, such as `time limit` for `TIME_LIMIT` and `timeLimit`. */
const simplify = (text: string) => text.replace(/^is(?=\p{Lu})/u, "").toLowerCase().replace(/^(?:the|an?)\s+/, "").replace(/[^\p{L}\p{N}]/gu, "");
const getLast = (name: string) => name.split(".").at(-1) ?? name;

/** The last key of a setting, such as `@types/bun` in `package.json#devDependencies."@types/bun"`. */
const getLastKey = (id: string) => /"((?:[^"\\]|\\.)*)"$/.exec(id)?.[1] ?? getLast(id);

const listExternal = ({ external = {} }: Config) => Object.values(external).flat();

const createLookup = (project: Project, code: readonly CodeFile[], api: Api) => {
  const isIgnored = (path: string) => project.config.ignore?.some((pattern) => matchPath(path, pattern)) ?? false;
  const all = code.flatMap(({ symbols }) => symbols);
  const isIgnoredPart = ({ id, file }: CodeSymbol) => isIgnored(file) || (project.config.ignore?.some((pattern) => matchPart(id, pattern)) ?? false);
  const ignored = new Set(all.filter(isIgnoredPart));
  const byFile = group(all, ({ file }) => [file]);
  // A value in a data file has a short name that says nothing, such as the `publish` of `jobs.publish`.
  const byName = group(all, (symbol) => (symbol.isCode ? [removeCount(symbol.name), getLast(removeCount(symbol.name)), getOwnName(symbol)] : [symbol.name]).filter((name) => name !== ""));
  const byWord = group(all.filter(({ isCode }) => isCode), ({ words }) => words);
  const byLiteral = group(all, ({ literals }) => literals);
  const byTitle = group(all.filter((symbol) => symbol.isDeclared && symbol.id.includes("#") && !getOwnName(symbol).includes(".") && !ignored.has(symbol)), (symbol) => [simplify(getOwnName(symbol))]);
  const entries = new Map(api.entries.map((entry) => [entry.name, entry]));
  const indexes = project.config.api?.flatMap((source) => ("exports" in source ? [source.exports] : [])) ?? [];
  const external = listExternal(project.config);
  const ownNames = new Set(["wiki.json", "wiki.lock.json", project.repository.split("/")[1], ...Object.keys(project.config.examples?.folders ?? {})]);
  const usedExternal = new Set<string>();
  const aliases = new Map<string, string>();

  // `import "release.js" as Release` in QML gives a file another name.
  for (const { path, text } of project.files.filter((file) => file.path.endsWith(".qml"))) {
    for (const [, file = "", alias = ""] of text.matchAll(/^\s*import\s+"([^"]+\.m?js)"\s+as\s+(\w+)/gm)) aliases.set(alias, posix.join(posix.dirname(path), file));
  }

  const getFileSymbols = (path: string) => byFile.get(path) ?? [];

  const listMember = ({ name, file }: Entry, member: string) => {
    const own = getFileSymbols(file);
    const exact = own.filter((symbol) => getOwnName(symbol) === member || getOwnName(symbol) === `${name}.${member}`);

    return exact.length > 0 ? exact : listEntry({ name, file });
  };

  /** The symbol of an entry. For a type of QML or a script, it is the text of the file itself. */
  const listEntry = ({ name, file }: Pick<Entry, "name" | "file">) => {
    const own = getFileSymbols(file);
    const [first] = name.split(".");
    const exact = own.filter((symbol) => getOwnName(symbol) === first);
    const reexports = indexes.filter((index) => index !== file).flatMap((index) => getFileSymbols(index).filter((symbol) => getOwnName(symbol) === first));

    return [...(exact.length > 0 ? exact : own.filter(({ id }) => id === file)), ...reexports];
  };

  const isExternal = (name: string) => {
    if (ownNames.has(name)) return true;

    const found = external.find((item) => item === name || (item.endsWith(".*") && (name.startsWith(item.slice(0, -1)) || name === item.slice(0, -2))));

    if (found !== undefined) usedExternal.add(found);

    return found !== undefined;
  };

  const listCommand = (command: Command) => {
    const source = project.config.api?.find((item) => "command" in item && item.name === command.name);
    const words = source && "command" in source ? source.command : [];
    const named = words.flatMap((word) => getFileSymbols(word));

    // A package gives its command another way than its own file, such as `python -m`.
    return named.length > 0 ? named.filter(({ id, literals }) => !id.includes("#") || [...literals].some((text) => /usage:/i.test(text))) : all.filter(({ id }) => /__main__\.py$/.test(id));
  };

  /** Keeps the symbols that a name most likely means: code before data, and the near ones when there are several. A name in an ignored file ties nothing. */
  const pick = (every: readonly CodeSymbol[], tied: ReadonlySet<CodeSymbol>): readonly CodeSymbol[] => {
    const found = every.filter((symbol) => !ignored.has(symbol));

    if (found.length <= 1) return found;
    if (found.some((symbol) => tied.has(symbol))) return found.filter((symbol) => tied.has(symbol));

    const files = new Set([...tied].map(({ file }) => file));
    const first = found.filter(({ isCode }) => isCode);
    const near = found.filter(({ file }) => files.has(file));
    const own = [first.filter((symbol) => near.includes(symbol)), first, near, found].find((list) => list.length > 0) ?? [];

    return own.length <= MOST_PLACES ? own : [];
  };

  /** A word such as `on` or a number such as 10 is in many places by chance, so it only counts near the code that the section names. */
  const pickNear = (every: readonly CodeSymbol[], tied: ReadonlySet<CodeSymbol>) => {
    const files = new Set([...tied].map(({ file }) => file));

    return pick(every.filter(({ file }) => files.has(file)), tied);
  };

  /** A word such as `target` that is deep inside another part, and a name of Qt such as `Component.onCompleted`, say too little on their own. */
  const pickNamed = (name: string, tied: ReadonlySet<CodeSymbol>): Finding => {
    const isPlain = PLAIN_WORD.test(name);
    const isWeak = (symbol: CodeSymbol) => symbol.isCode && symbol.id.includes("#") && (symbol.isDeclared ? isPlain && getOwnName(symbol).includes(".") : isPlain || /^\p{Lu}/u.test(name));
    const every = byName.get(name) ?? [];
    const strong = every.filter((symbol) => !isWeak(symbol));

    return strong.length > 0 ? { symbols: pick(strong, tied) } : createFinding(pickNear(every, tied));
  };

  /** A section with the title `Channel` also describes `CHANNEL` and `isChannel`, and `The time limit` describes `TIME_LIMIT`. */
  const listTitled = (title: string): readonly CodeSymbol[] => byTitle.get(simplify(title)) ?? [];

  /** The file of a link, or the ignored files in its folder. A folder of the code says too little about what a section describes. */
  const listLinked = (path: string) => (byFile.has(path) ? getFileSymbols(path) : [...ignored].filter(({ file }) => file.startsWith(`${path}/`))).filter(({ id }) => !id.includes("#"));

  /** The smallest part around each of the lines. */
  const listLines = (path: string, [from, to]: readonly [number, number]): readonly CodeSymbol[] => {
    const own = getFileSymbols(path);
    const found = new Set<CodeSymbol>();

    // A page can name lines that the file does not have.
    const last = Math.min(to, Math.max(0, ...own.map(({ lastLine }) => lastLine)));

    for (let line = from; line <= last; line++) {
      const around = own.filter((symbol) => symbol.line <= line && symbol.lastLine >= line);
      const least = Math.min(...around.map((symbol) => symbol.lastLine - symbol.line));

      for (const symbol of around) if (symbol.lastLine - symbol.line === least) found.add(symbol);
    }

    return found.size > 0 ? [...found] : listLinked(path);
  };

  /** Finds a text such as `newest.txt` in a longer text of the code. */
  const findInTexts = (text: string): readonly CodeSymbol[] => {
    const pattern = new RegExp(`(?<![\\w.-])${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);

    return all.filter(({ literals }) => [...literals].some((literal) => literal.includes(text) && pattern.test(literal)));
  };

  /** The ignored files that declare a name, when no other file has it. A helper of the tests is no part of the project for a reader. */
  const listOnlyIgnored = (name: string): readonly string[] => {
    const places = [byName, byWord, byLiteral].flatMap((places) => places.get(name) ?? []);

    if (places.some((symbol) => !ignored.has(symbol))) return [];

    return [...new Set((byName.get(name) ?? []).filter((symbol) => symbol.isDeclared && getOwnName(symbol) === name).map(({ file }) => file))];
  };

  const isKnownWord = (word: string) => byWord.has(word) || byLiteral.has(word) || byName.has(word);

  return { all, byName, byWord, byLiteral, entries, aliases, external, usedExternal, getFileSymbols, listMember, listEntry, isExternal, listCommand, isKnownWord, listOnlyIgnored, listTitled, listLinked, listLines, pick, pickNear, pickNamed, isIgnored, isIgnoredPart, findInTexts };
};

type Lookup = ReturnType<typeof createLookup>;

const findName = (lookup: Lookup, name: string, scope: readonly Entry[], tied: ReadonlySet<CodeSymbol>): Finding => {
  const { byName, byWord, byLiteral, entries, aliases, isExternal, listMember, listEntry, getFileSymbols, isKnownWord, pick, pickNear, pickNamed, findInTexts } = lookup;

  if (isExternal(name)) return NOTHING;

  const [head = "", ...rest] = name.split(".");
  const last = getLast(name);
  const entry = entries.get(name);

  if (entry) return { symbols: listEntry(entry) };
  if (rest.length > 0) {
    const file = aliases.get(head);
    const owner = entries.get(head);

    if (file || owner) {
      const member = rest[0] ?? "";
      const symbols = file ? getFileSymbols(file).filter((symbol) => getOwnName(symbol) === member) : owner?.members.some((other) => other.name === member) ? listMember(owner, member) : (byName.get(`${head}.${member}`) ?? []);

      // The type of a member is not known here, so the rest of the chain needs at least a name that exists.
      const unknown = rest.slice(1).find((word) => !isKnownWord(word) && !isExternal(word) && !LANGUAGE_NAMES.has(word));

      if (symbols.length > 0 && unknown) return { symbols: [], problem: `the code has no ${unknown}` };

      return symbols.length > 0 ? { symbols } : { symbols: [], problem: `${owner ? owner.name : head} has no ${member}` };
    }
    if (byName.has(name)) return pickNamed(name, tied);
    if (LANGUAGE_NAMES.has(head) && !byName.has(head)) return NOTHING;

    const unknown = [head, ...rest].find((word) => !isKnownWord(word));

    if (unknown === undefined) return { symbols: pick(byName.get(last) ?? byWord.get(last) ?? [], tied) };

    const texts = findInTexts(name);

    return texts.length > 0 ? { symbols: pick(texts, tied) } : { symbols: [], problem: `the code has no ${unknown}` };
  }

  const own = scope.filter(({ members }) => members.some((member) => member.name === name));

  if (own.length > 0) return { symbols: own.flatMap((owner) => listMember(owner, name)) };

  // A parameter of a function that the section describes.
  if (scope.some(({ members: list }) => list.some(({ label }) => new RegExp(`\\(.*(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$]).*\\)`).test(label)))) return NOTHING;

  const members = [...entries.values()].filter((other) => other.members.some((member) => member.name === name)).flatMap((other) => listMember(other, name));

  if (members.length > 0) return { symbols: pick([...new Set(members)], tied) };
  if (LANGUAGE_NAMES.has(name) && !byName.has(name)) return NOTHING;
  if (byName.has(name)) return pickNamed(name, tied);

  const places = byLiteral.get(name) ?? byWord.get(name) ?? [];

  if (PLAIN_WORD.test(name) && places.length > 0) {
    return createFinding(pickNear(places, tied));
  }
  if (byLiteral.has(name)) return { symbols: pick(byLiteral.get(name) ?? [], tied) };
  if (byWord.has(name)) return /^\p{Lu}.*\p{Ll}/u.test(name) ? NOTHING : { symbols: pick(byWord.get(name) ?? [], tied) };

  return name.length > 3 && findInTexts(name).length > 0 ? NOTHING : { symbols: [], problem: "the code has no such name" };
};

/** The text of a script in `package.json`. */
const findScript = ({ files }: Project, name: string) => {
  for (const { path, text } of files) {
    if (basename(path) !== "package.json") continue;

    const { scripts = {} } = JSON.parse(text) as { scripts?: Readonly<Record<string, string>> };

    if (Object.hasOwn(scripts, name)) return { path, text: scripts[name] ?? "" };
  }

  return null;
};

type Target = { readonly command: Command | null; readonly args: readonly string[]; /** The scripts on the way to the command. */ readonly scripts: readonly { readonly path: string; readonly name: string }[]; readonly problem?: string };

/** Finds the command that a line starts in the end, also through the scripts of `package.json`. */
const findTarget = (project: Project, api: Api, line: string, scripts: Target["scripts"] = []): Target => {
  const { name, args, isScript } = readCall(line);
  const command = api.commands.find((other) => other.name === name);

  if (command && !isScript) return { command, args, scripts };

  const words = readWords(line);
  const isFile = isScript && project.paths.has(posix.normalize(name));

  if (isScript && !isFile) {
    const script = findScript(project, name);

    if (!script) return { command: command ?? null, args, scripts, ...(command || name === "" ? {} : { problem: `package.json has no script ${name}` }) };
    if (scripts.some((other) => other.name === name)) return { command: null, args, scripts };

    // The shell gives the rest of the line to the last command of the script.
    return findTarget(project, api, [splitCommands(script.text).at(-1) ?? "", ...args.map((arg) => (/[\s"]/.test(arg) ? `'${arg}'` : arg))].join(" "), [...scripts, { path: script.path, name }]);
  }

  // `bun src/cli.ts check` starts the same program as the `command` in wiki.json.
  for (const source of project.config.api ?? []) {
    if (!("command" in source)) continue;

    const start = source.command.filter((word) => word !== "--help" && word !== "-h");
    const given = isFile ? [words[0] ?? "", posix.normalize(name), ...args] : words.map((word) => word.replace(/^\.\//, ""));

    if (start.length > 1 && start.every((word, index) => word.replace(/^\.\//, "") === given[index])) return { command: api.commands.find((other) => other.name === source.name) ?? null, args: given.slice(start.length), scripts };
  }

  return { command: null, args, scripts };
};

const findCall = (project: Project, api: Api, lookup: Lookup, line: string, isMention = false): Finding | null => {
  const { command, args, scripts, problem: mistake } = findTarget(project, api, line);
  const symbols = scripts.flatMap(({ path, name }) => lookup.byName.get(`scripts.${quoteKey(name)}`)?.filter(({ file }) => file === path) ?? []);

  if (mistake) return { symbols, problem: mistake };
  // Nothing can compare the options of a script that starts another program.
  if (!command) return scripts.length > 0 ? { symbols, isFree: args.length > 0 } : null;

  const problem = findCallProblem(command, args, isMention);
  const all = [...symbols, ...lookup.listCommand(command)];

  return problem ? { symbols: all, problem: `${command.name} ${problem}` } : { symbols: all };
};

/** A text without a letter, such as `0`, is in many places by chance too, and one sign such as `.` says nothing at all. */
const findText = ({ byLiteral, pick, pickNear }: Lookup, text: string, tied: ReadonlySet<CodeSymbol>): Finding =>
  /^[^\p{L}\p{N}]$/u.test(text) ? FREE : createFinding((/\p{L}/u.test(text) ? pick : pickNear)(byLiteral.get(text) ?? [], tied));

const findCode = (project: Project, api: Api, lookup: Lookup, code: string, scope: readonly Entry[], tied: ReadonlySet<CodeSymbol>): Finding => {
  const text = code.trim();

  if (lookup.isExternal(text)) return NOTHING;

  const call = findCall(project, api, lookup, text, true);

  if (call && (/\s/.test(text) || api.commands.some(({ name }) => name === text))) return call;

  if (/^--?[A-Za-z]/.test(text)) {
    const [option = ""] = text.split(/[ =]/);
    const owners = api.commands.filter(({ usage }) => new RegExp(`(?<![\\w-])${option}(?![\\w-])`).test(usage));

    if (owners.length > 0) return { symbols: owners.flatMap(lookup.listCommand) };

    // A program without a usage text reads its options itself, such as `--level=`.
    const readers = [option, `${option}=`].flatMap((name) => lookup.byLiteral.get(name) ?? []);

    if (readers.length > 0) return { symbols: lookup.pick(readers, tied) };

    return api.commands.length > 0 ? { symbols: [], problem: `no command has the option ${option}` } : FREE;
  }

  // Nothing else is about an ignored file, so its full path stands for everything in it.
  if (project.paths.has(text)) return { symbols: lookup.getFileSymbols(text).filter(({ id }) => lookup.isIgnored(text) || !id.includes("#")) };

  const files = [...project.paths].filter((path) => text.length > 3 && path.endsWith(`/${text}`));

  if (files.length > 0) return { symbols: files.filter((path) => !lookup.isIgnored(path)).flatMap(lookup.getFileSymbols).filter(({ id }) => !id.includes("#")) };
  if (/^[\w.-]+(?:\/[\w.-]*)*$/.test(text) && [...project.paths].some((path) => path.startsWith(`${text.replace(/\/$/, "")}/`))) return NOTHING;

  const [, quoted] = /^["']([^"']*)["']$/.exec(text) ?? [];

  if (quoted !== undefined) {
    if (lookup.byLiteral.has(quoted)) return findText(lookup, quoted, tied);

    return /^[A-Za-z][\w-]+$/.test(quoted) ? { symbols: [], problem: "the code has no such text" } : FREE;
  }

  const [, chain] = CHAIN.exec(text) ?? [];

  if (chain) return findName(lookup, chain, scope, tied);
  if (lookup.byLiteral.has(text)) return findText(lookup, text, tied);

  // A longer piece of code. A wrong member of a known part is a mistake here too, and other words prove nothing.
  const symbols: CodeSymbol[] = splitWords(text).filter((word) => project.paths.has(word)).flatMap(lookup.getFileSymbols);
  let isKnown = symbols.length > 0;

  for (const { 0: part, index } of text.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g)) {
    const found = findName(lookup, part, scope, tied);

    // The same file name in a folder that the project does not have is another file.
    if (text[index - 1] === "/" && found.symbols.some(({ id }) => !id.includes("#"))) continue;

    const [head = ""] = part.split(".");

    if (found.problem && part.includes(".") && (lookup.entries.has(head) || lookup.aliases.has(head))) return found;
    if (!found.problem) {
      isKnown ||= found.symbols.length > 0;
      symbols.push(...found.symbols);
    }
  }

  return isKnown ? { symbols } : FREE;
};

/** Finds the symbols with a number that the text gives, also as `5 seconds` for 5000. */
const findNumbers = ({ byLiteral, pick, pickNear }: Lookup, prose: string, tied: ReadonlySet<CodeSymbol>): readonly CodeSymbol[] =>
  [...prose.matchAll(/(?<![\w.-])\d[\d,_]*(?:\.\d+)?(?![\w-]*\.\w)/g)].flatMap(({ 0: digits, index }) => {
    const number = Number(digits.replace(/[,_]/g, ""));
    const after = prose.slice(index + digits.length);
    const factor = UNITS.find(([unit]) => unit.test(after))?.[1];
    const find = (value: number) => (byLiteral.get(String(value)) ?? []).filter(({ isCode }) => isCode);

    return [...(number >= 100 ? pick(find(number), tied) : number >= 10 ? pickNear(find(number), tied) : []), ...(factor ? pick(find(number * factor), tied) : [])];
  });

/** Finds the settings with a full version that the text gives, such as 5.101.4. Nobody writes one by chance, so it also counts in a part that `wiki.json` leaves out. When many packages have it, the ones that the text names come first. */
const findVersions = ({ byLiteral }: Lookup, text: string): readonly CodeSymbol[] =>
  [...text.matchAll(/(?<![\w.-])v?(\d+\.\d+\.\d+(?:-[\w.]+)?)(?![\w-]|\.\w)/g)].flatMap(([, version = ""]) => {
    const found = [...new Set(["", "^", "~", "==", ">=", "v"].flatMap((sign) => byLiteral.get(`${sign}${version}`) ?? []))].filter(({ isCode }) => !isCode);

    const named = found.length > MOST_PLACES ? found.filter(({ id }) => text.includes(getLastKey(id))) : [];

    return named.length > 0 ? named : found;
  });

/** Finds the parts of the API in an example, and the members of them that it uses. */
const findUsed = ({ entries, listEntry, listMember }: Lookup, code: string): readonly CodeSymbol[] => {
  const words = new Set(tokenize(code).tokens.map(({ text }) => text));

  return [...entries.values()]
    .filter(({ name }) => words.has(name) || (name.includes(".") && (words.has(name.split(".")[0] ?? "") || code.includes(name))))
    .flatMap((entry) => [...listEntry(entry), ...entry.members.filter(({ name }) => words.has(name)).flatMap(({ name }) => listMember(entry, name))]);
};

const SHELLS = new Set(["sh", "bash", "shell", "console", "powershell", "bat", "cmd"]);

export const isShell = (language: string) => SHELLS.has(language);

/** The commands in a workflow of GitHub. */
const listRuns = (code: string): readonly string[] => {
  const find = (value: unknown): readonly string[] =>
    typeof value === "object" && value !== null ? Object.entries(value).flatMap(([key, item]) => (key === "run" && typeof item === "string" ? [item] : find(item))) : [];

  try {
    return find(Bun.YAML.parse(code));
  } catch {
    // The check of the examples reports it.
    return [];
  }
};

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

/** Tells which symbols each one uses. */
const createReferences = (code: readonly CodeFile[]) => {
  const files = new Map(code.map((file) => [file.path, file]));
  const resolve = createResolver(new Set(files.keys()));
  const passes = new Map(code.map(({ path, passes: own = [] }) => [path, own.flatMap((text) => resolve(path, text))]));
  const uses = new Map(code.map((file) => [file.path, addPassed([...file.uses].flatMap((text) => resolve(file.path, text)), passes)]));
  const byLast = group(
    code.flatMap(({ symbols }) => symbols).filter(({ isDeclared, isDefault }) => isDeclared || isDefault),
    (symbol) => [getLast(getOwnName(symbol)) || getStem(symbol.file), ...(symbol.isDefault ? [DEFAULT_IMPORT] : [])],
  );

  // Only the root of a QML file has names that other files can use, and a word such as `delete` alone does not say whose member it is.
  const isShared = (symbol: CodeSymbol) => !getOwnName(symbol).includes(".");

  return ({ id, file, words }: CodeSymbol): readonly CodeSymbol[] => {
    // A class is also its members.
    const members = file.endsWith(".qml") || !id.includes("#") ? [] : (files.get(file)?.symbols.filter((other) => other.id.startsWith(`${id}.`)) ?? []);

    return [...members, ...[...words].flatMap((word) => (byLast.get(word) ?? []).filter((other) => other.id !== id && (other.file === file || (isShared(other) && uses.get(file)?.has(other.file)))))];
  };
};

export const tieSections = (project: Project, code: readonly CodeFile[], api: Api): Ties => {
  const { config } = project;
  const lookup = createLookup(project, code, api);
  const exampleFiles = new Set(project.pages.flatMap((page) => page.sections.flatMap(({ examples }) => examples.flatMap(({ file }) => (file ? [file, posix.basename(file)] : [])))));
  const symbols = new Map(lookup.all.map((symbol) => [symbol.id, symbol]));
  const direct = new Map<string, ReadonlyMap<CodeSymbol, string>>();
  /** The symbols that each section names itself. */
  const namedBy = new Map<string, ReadonlySet<CodeSymbol>>();
  /** The symbols that a section names. A section that only has a text or a number of a symbol does not describe it, and a value that the code gives to a name of Qt stays a part of its type. */
  const described = new Set<CodeSymbol>();
  /** The symbols that a marker for a whole file or the words of a title tie to a section. Both say little about one part. */
  const loose = new Set<CodeSymbol>();
  const free = new Map<string, readonly string[]>();
  /** The files that a section names as a whole. Their parts can change without a change of what the section says, so this only gives a hint. */
  const mentioned = new Map<string, ReadonlySet<string>>();
  const problems: string[] = [];
  const sections = project.pages.flatMap((page) => page.sections);

  const readTitle = (title: string) => /^([\w$.-]+)/.exec(title)?.[1] ?? "";

  const tie = (section: Section, shown: ReadonlySet<string>, isLayout: boolean) => {
    const tied = new Set<CodeSymbol>();
    const named = new Set<CodeSymbol>();
    const reasons = new Map<CodeSymbol, string>();
    const unclear: string[] = [];
    const whole = new Set(section.codes.filter((text) => project.paths.has(text)));
    const add = (found: readonly CodeSymbol[], reason: string, isNamed: (symbol: CodeSymbol) => boolean = () => true) => {
      for (const symbol of found) {
        if (isNamed(symbol)) named.add(symbol);
        if (!tied.has(symbol)) reasons.set(symbol, reason);
        tied.add(symbol);
      }
    };
    const names = [...section.path.slice(1).map(readTitle), ...section.blocks.map(({ name }) => name)];
    const scope = [...new Set(names.flatMap((name) => api.entries.filter((entry) => entry.name === name || entry.name.startsWith(`${name}.`))))];

    for (const mark of [...(section.marks ?? []), ...section.extras]) {
      if (mark === "none") continue;

      const files = code.filter(({ path }) => matchPath(path, mark));
      const parts = lookup.all.filter(({ id }) => matchPart(id, mark));
      const found = parts.length > 0 ? parts : files.length > 0 ? files.flatMap((file) => file.symbols.filter((symbol) => lookup.isIgnored(file.path) || !lookup.isIgnoredPart(symbol))) : (lookup.byName.get(mark) ?? []);

      if (found.length === 0) problems.push(`${section.key}: the marker names ${mark}, and the code has no such file or name`);
      const isWhole = parts.length === 0 && files.length > 0;

      add(found, "a marker", () => !isWhole);
      if (isWhole) for (const symbol of found) loose.add(symbol);
    }
    for (const { name, token } of section.blocks) {
      const entry = lookup.entries.get(name);
      const command = api.commands.find((other) => other.name === name);

      if (command) add(lookup.listCommand(command), "a marker");
      if (!entry) continue;
      add(lookup.listEntry(entry), "a marker");
      if (token?.type === "table") add(entry.members.filter(({ label }) => token.rows.some(([cell]) => cell?.text === showCode(label))).flatMap((member) => lookup.listMember(entry, member.name)), "its table");
    }

    // A marker decides. The names in the section are still compared with the code, and they add nothing.
    const isOutside = section.marks?.includes("none") ?? false;
    const isMarked = section.marks?.some((mark) => mark !== "none") ?? false;

    // A marker cannot know that a text gives the version of another part.
    if (!isOutside) add(findVersions(lookup, `${section.prose} ${section.codes.join(" ")}`), "a version in the text", () => false);

    const marked = isMarked ? new Map(reasons) : null;
    const title = section.path.length > 1 ? readTitle(section.path.at(-1) ?? "") : "";
    const titled = lookup.entries.get(title);

    if (titled) add(lookup.listEntry(titled), "its title");
    // A title such as `Requests` can have the word of some code by chance.
    if (section.path.length > 1) {
      const found = lookup.listTitled(section.path.at(-1) ?? "");

      add(found, "its title", () => false);
      if (!isMarked && !isOutside) for (const symbol of found) loose.add(symbol);
    }
    for (const { language, code: text } of section.examples) {
      if (!isShell(language)) add(findUsed(lookup, text), "an example");
      if (isShell(language) || /^ya?ml$/.test(language)) {
        for (const line of isShell(language) ? splitCommands(text) : listRuns(text).flatMap(splitCommands)) {
          const found = findCall(project, api, lookup, line);

          if (found?.problem) problems.push(`${section.key}: \`${line}\` is wrong, ${found.problem}`);
          if (!found || found.isFree) unclear.push(line);
          add(found?.symbols ?? [], `the command \`${line}\``);
        }
      }
    }

    for (const link of section.links) {
      const { path, lines } = readRepositoryLink(project, link, section.path[0] === "README") ?? {};

      if (path === undefined) continue;
      if (!lines) whole.add(path);
      add(lines ? lookup.listLines(path, lines) : lookup.listLinked(path), "a link");
    }

    // The clear names come first, because they tell which one of several places an unclear name means.
    for (const isLast of [false, true]) {
      for (const text of new Set(section.codes)) {
        const isCommand = api.commands.some(({ name }) => text === name || text.startsWith(`${name} `));

        // Names of other products are no mistake here.
        if (isOutside && !isCommand && !lookup.entries.has(text)) continue;

        const words = new Set(text.split(/[^\w$]+/));
        const isNamed = (symbol: CodeSymbol) => !symbol.isCode || !symbol.id.includes("#") || (symbol.isDeclared && words.has(getLast(getOwnName(symbol))));
        const answer = findCode(project, api, lookup, text, scope, tied);
        // The name of an example can also be a name that the code reads, such as `manifest.json`.
        const found = answer.problem && exampleFiles.has(text) ? NOTHING : answer;

        if (!isLast) {
          if (found.symbols.length === 1 || project.paths.has(text)) add(found.symbols, `\`${text}\``, isNamed);
          continue;
        }
        const [, name = ""] = CHAIN.exec(text) ?? [];
        const hidden = shown.has(name) ? [] : lookup.listOnlyIgnored(name).filter((file) => ![...tied].some((symbol) => symbol.file === file));

        if (found.problem) problems.push(`${section.key}: \`${text}\` is wrong, ${found.problem}`);
        else if (hidden.length > 0) problems.push(`${section.key}: \`${text}\` is wrong, only ${hidden[0]} has it, and wiki.json ignores that file. Name the file too, if the section is about it.`);
        if (found.isFree) unclear.push(text);
        add(found.symbols, `\`${text}\``, isNamed);
      }
    }
    if (!isOutside) add(findNumbers(lookup, `${section.prose} ${section.codes.join(" ")}`, tied), "a number in the text", () => false);

    if (!isLayout && tied.size === 0 && section.marks === null && section.text.trim() !== "") {
      problems.push(`${section.key} names no code, so nothing tells when it is out of date. Add <!-- code: a file or a name -->, or <!-- code: none -->.`);
    }
    if (isOutside && section.codes.some((text) => lookup.entries.has(text))) problems.push(`${section.key} has <!-- code: none -->, and it names ${section.codes.filter((text) => lookup.entries.has(text)).join(", ")}`);

    const own = marked ?? (isOutside ? new Map<CodeSymbol, string>() : reasons);

    direct.set(section.key, own);
    namedBy.set(section.key, named);
    for (const symbol of own.keys()) if (named.has(symbol)) described.add(symbol);
    free.set(section.key, unclear);
    mentioned.set(section.key, whole);
  };

  for (const page of project.pages) {
    // A name that an example of the page declares needs no other place.
    const shown = new Set(page.sections.flatMap(({ examples }) => examples.flatMap(({ code: text }) => tokenize(text).tokens.map((token) => token.text))));

    for (const section of page.sections) tie(section, shown, isLayoutPage(page.name));
  }

  const { isIgnored, isIgnoredPart } = lookup;
  const findReferences = createReferences(code.filter(({ path }) => !isIgnored(path)));
  const covered = new Set([...direct.values()].flatMap((tied) => [...tied.keys()]));
  /** The symbols that need no other section. */
  const placed = new Set(described);
  const all = new Map<string, ReadonlyMap<CodeSymbol, string>>();

  /**
   * A section is also about the code behind it that no section describes. A change there can change what the section says.
   * Loose code already has a section, so it only comes to the sections that name the code in front of it, and it brings nothing else.
   */
  const addBehind = (key: string, from: ReadonlyMap<CodeSymbol, string>) => {
    const found = new Map([...from, ...(all.get(key) ?? [])]);
    const queue = [...from.keys()];
    const near = new Set(queue.filter((symbol) => namedBy.get(key)?.has(symbol)));

    for (let symbol = queue.pop(); symbol; symbol = queue.pop()) {
      for (const other of findReferences(symbol)) {
        if (found.has(other) || described.has(other)) continue;
        if (loose.has(other) && !near.has(symbol)) continue;
        found.set(other, `used by ${symbol.name}`);
        covered.add(other);
        placed.add(other);
        if (loose.has(other)) continue;
        if (near.has(symbol)) near.add(other);
        queue.push(other);
      }
    }
    all.set(key, found);
  };

  for (const [key, tied] of direct) addBehind(key, tied);

  // Nothing names the handlers and the inner objects of a QML type, or the inside of a command, so they belong to the section with its table.
  // In a file with several of them, only a person can say whose part it is.
  const homes = [...api.entries, ...api.commands.flatMap((command) => [...new Set(lookup.listCommand(command).map(({ file }) => file))].map((file) => ({ name: command.name, file })))];

  for (const [file, own] of group(homes, (home) => [home.file])) {
    const names = new Set(own.map(({ name }) => name.split(".")[0]));
    const rest = code.find(({ path }) => path === file)?.symbols.filter((symbol) => symbol.isCode && !placed.has(symbol)) ?? [];
    const [name = ""] = names;

    if (names.size > 1 || rest.length === 0) continue;
    for (const { key, blocks } of sections) {
      if (!blocks.some((block) => block.name === name || block.name.startsWith(`${name}.`))) continue;
      for (const symbol of rest) covered.add(symbol);
      addBehind(key, new Map(rest.map((symbol) => [symbol, `in the file of ${name}`])));
    }
  }

  for (const { path, symbols: own } of code) {
    const missing = own.filter((symbol) => !covered.has(symbol) && !isIgnoredPart(symbol));

    if (missing.length === 0) continue;

    const names = missing.map((symbol) => (symbol.id === path ? "the file itself" : symbol.name)).join(", ");
    const marker = missing.length === own.length || missing.length > 3 || missing.some((symbol) => symbol.id === path) ? path : missing.map(({ id }) => id).join(", ");

    problems.push(`No section is about ${names} in ${path}. Add <!-- also code: ${marker} --> to one, or add the file to ignore in wiki.json.`);
  }
  for (const { path } of code) if (path.includes("#") && !isIgnored(path)) problems.push(`${path} has a # in its name, and no marker can name such a file. Give it another name.`);
  for (const pattern of config.ignore ?? []) if (!code.some(({ path, symbols: own }) => matchPath(path, pattern) || own.some(({ id }) => matchPart(id, pattern)))) problems.push(`wiki.json ignores ${pattern}, and no file matches it`);
  for (const name of lookup.external) if (!lookup.usedExternal.has(name)) problems.push(`wiki.json lists ${name} in external, and no page needs it`);

  const listFurther = (ids: readonly string[]) => {
    const users = group(lookup.all.flatMap((symbol) => findReferences(symbol).map((used) => ({ symbol, used }))), ({ used }) => [used.id]);
    const found = new Set(ids);
    const files = ids.map((id) => id.split("#")[0] ?? id);
    const keys = new Set([...mentioned].filter(([, paths]) => files.some((file) => paths.has(file))).map(([key]) => key));

    // The loop also reaches the symbols that it adds.
    for (const id of found) {
      for (const [key, tied] of direct) if ([...tied.keys()].some((symbol) => symbol.id === id)) keys.add(key);
      for (const { symbol } of users.get(id) ?? []) found.add(symbol.id);
    }

    return [...keys].filter((key) => !ids.some((id) => [...(all.get(key)?.keys() ?? [])].some((symbol) => symbol.id === id)));
  };

  return { symbols, sections: new Map([...all].map(([key, found]) => [key, new Map([...found].map(([{ id }, reason]) => [id, reason]))])), listFurther, problems, free };
};
