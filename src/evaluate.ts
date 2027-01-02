import type { Tokens } from "marked";

import { isOwnLink } from "./compare.js";
import { readConfig } from "./config.js";
import { canInsertAtRoot, checkExamples, insertAtRoot } from "./examples.js";
import { type Loaded, listProblems } from "./load.js";
import { createEntries, listChanges } from "./lock.js";
import { canStillOpen } from "./names.js";
import { type Example, type Page, type Section, readPage } from "./pages.js";
import { CONFIG_FILE, type Project, matchPart, matchPath } from "./project.js";
import { type CodeFile, type SourceFile, readCode } from "./symbols.js";
import { isShell, tieSections } from "./ties.js";
import { tokenize } from "./tokens.js";

type Damage = { readonly path: string; readonly line: number; readonly from: string; readonly to: string; /** All of them together take gigabytes in a large project, so each one comes only when someone asks. */ readonly getText: () => string; /** An import counts where the code uses it. */ readonly isImport: boolean };

/** How many mistakes the eval made, the ones that nothing noticed, and the places where it has no right way to make one. */
export type Result = { readonly made: number; readonly unnoticed: readonly string[]; readonly untried?: readonly string[] };

export type CodeResult = {
  readonly code: Result;
  readonly settings: Result;
  /** The files that count only as a whole. */
  readonly whole: Result;
  /** The number of sections that one change of the code sends someone to, for each change. */
  readonly counts: readonly number[];
  /** Changes that leave no valid file, so nobody could have made them. */
  readonly broken: number;
  /** Changes in parts that `wiki.json` leaves out. */
  readonly ignored: number;
  /** `true` when nothing but `wiki.json` was changed. */
  readonly isEmpty: boolean;
};

const TEXTS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/;
const PYTHON_COMMENT = /(?<comment>#[^\n]*|"""[^]*?"""|'''[^]*?''')/;
const HASH_COMMENT = /(?<comment>(?<!\S)#[^\n]*)/;
const ONLY_COMMENTS = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[^]*?\*\/)*$/;
const PARTS = /\b0[xX][\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?\b|===|!==|=>|\+\+|--|==|!=|<=|>=|&&|\|\||\b(?:true|false|True|False|and|or)\b|[A-Za-z_$][\w$]*|[<>+*%-]/;
/** The names can stand on their own lines between brackets. */
const IMPORT = /^[ \t]*(?:import|from|\.import|\.pragma|pragma)\b(?:[^\n;({]*[({][^)}]*[)}])?/gm;
const SWAPS: Readonly<Record<string, string>> = {
  ...{ "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<=": ">", ">=": "<", "&&": "||", "||": "&&", "<": ">=", ">": "<=", "++": "--", "--": "++", "+": "-", "-": "+", "*": "+", "%": "*" },
  ...{ true: "false", false: "true", True: "False", False: "True", and: "or", or: "and" },
};

/** A changed keyword leaves no valid code. */
const KEYWORDS = new Set(
  "abstract alias any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number of on pragma private property protected public readonly required return satisfies set signal static string super switch symbol this throw try type typeof undefined unknown var void while with yield".split(" "),
);

/** Types of a QML property, and another one that takes the same values. */
const QML_TYPES: Readonly<Record<string, string>> = { int: "real", real: "var", double: "var", string: "var", bool: "var", var: "string", url: "string", color: "string" };
/** Qt does not open `property string a: 1`. */
const IS_VALUE = /^\s+\w+\s*:\s*(?:[-+.\d]|(?:true|false|null)\b)/;

/** `others` has the names of the same file. One of them makes a mistake that leaves a valid file, and a new name does that only sometimes. */
const damage = (part: string, others: readonly string[]): string | null => {
  if (KEYWORDS.has(part)) return null;
  if (Object.hasOwn(SWAPS, part)) return SWAPS[part] ?? null;
  if (/^\d/.test(part)) return /^0x/i.test(part) ? `${part}1` : `1${part}`;
  if (/^["']/.test(part)) return `${part.slice(0, -1)}x${part.at(-1)}`;

  if (!/^[A-Za-z_$]/.test(part)) return null;

  const isType = /^[A-Z]/.test(part);
  const like = others.filter((name) => /^[A-Z]/.test(name) === isType);

  return like.length > 1 ? (like[(like.indexOf(part) + 1) % like.length] ?? null) : `${part}X`;
};

/** Qt does not open a file with a wrong type, a wrong name in front of a value, or a name that is there twice. Those places get another mistake, or none. */
const damageQml = (part: string, before: string, after: string, others: readonly string[]): string | null => {
  const isName = /^[A-Za-z_$]/.test(part);
  const line = before.slice(before.lastIndexOf("\n") + 1);

  if (/\bproperty\s+$/.test(before)) return Object.hasOwn(QML_TYPES, part) && !(part === "var" && IS_VALUE.test(after)) ? (QML_TYPES[part] ?? null) : null;
  if (/\bproperty\s+[\w.<>]+\s+$|\b(?:signal|function)\s+$|\bid\s*:\s*$/.test(before)) return KEYWORDS.has(part) ? null : `${part}X`;
  // A rectangle has all that an item has.
  if (isName && /^\s*\{/.test(after)) return part === "Item" ? "Rectangle" : null;
  if (isName && (/^(?:\.\w+)*\s*:/.test(after) || /\bon\s+$|\balias\b/.test(line) || /^\s*signal\b/.test(line))) return null;
  if (/^["']/.test(part) && /(?:color\w*|\bproperty\s+color\s+\w+)\s*:\s*$/i.test(before)) return part.slice(1, -1) === "teal" ? '"navy"' : '"teal"';

  if (/^["']/.test(part) && /\bproperty\s+date\s+\w+\s*:\s*$/.test(before)) return part.slice(1, -1) === "2001-02-03" ? '"2002-03-04"' : '"2001-02-03"';

  return damage(part, others.filter((name) => !Object.hasOwn(QML_TYPES, name)));
};

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Leaves only the code, with each part in its place. A piece that the reader of the code passes over must be a comment, or it stays. */
const hideComments = (path: string, text: string) => {
  if (/\.(?:py|ya?ml|toml)$/.test(path)) {
    const comment = path.endsWith(".py") ? PYTHON_COMMENT : HASH_COMMENT;

    return text.replace(new RegExp(`${comment.source}|${TEXTS.source}`, "g"), (all, found?: string) => (found === undefined ? all : blank(found)));
  }

  let end = 0;
  let clean = "";

  for (const token of [...tokenize(text).tokens, { start: text.length, end: text.length }]) {
    const gap = text.slice(end, token.start);

    clean += `${ONLY_COMMENTS.test(gap) ? blank(gap) : gap}${text.slice(token.start, token.end)}`;
    end = token.end;
  }

  return clean;
};

/**
 * Makes one mistake after the other in a file. It finds the places with its own pattern, and not with the readers of
 * the code, so it also reaches the places that a reader misses.
 */
export const damageCode = ({ path, text }: SourceFile): readonly Damage[] => {
  const clean = hideComments(path, text);
  const lines = text.split("\n");
  const findLine = (index: number) => text.slice(0, index).split("\n").length;
  const imports = [...text.matchAll(IMPORT)].map(({ 0: found, index }) => ({ first: findLine(index), last: findLine(index + found.length) }));
  const isImport = (line: number) => imports.some(({ first, last }) => first <= line && line <= last);
  const isQml = path.endsWith(".qml");
  const found = [...clean.matchAll(new RegExp(`${TEXTS.source}|${PARTS.source}`, "g"))];
  const names = [...new Set(found.map(([part]) => part).filter((part) => /^[A-Za-z_$]/.test(part) && !KEYWORDS.has(part) && !Object.hasOwn(SWAPS, part)))];
  const words = found.flatMap(({ 0: from, index }) => {
    // Each release changes the version, so the lock leaves it out on purpose.
    const isVersion = /(?:^|\/)(?:package\.json|pyproject\.toml)$/.test(path) && /\bversion"?\s*[:=]\s*$/.test(text.slice(0, index));
    const line = findLine(index);
    // Qt has no other module to take in its place, so an import comes twice below.
    const to = isVersion || (isQml && isImport(line)) ? null : isQml ? damageQml(from, clean.slice(0, index), clean.slice(index + from.length), names) : damage(from, names);

    return to === null ? [] : [{ path, line, from, to, isImport: isImport(line), getText: () => `${text.slice(0, index)}${to}${text.slice(index + from.length)}` }];
  });
  const cleanLines = clean.split("\n");
  const removed = lines.flatMap((from, index) => {
    if (!/\w/.test(cleanLines[index] ?? "")) return [];

    const place = { path, line: index + 1, isImport: isImport(index + 1) };

    if (isQml && place.isImport) {
      const again = `${from.replace(/\s*;?\s*$|\s+as\s.*$/, "")} as WikiCheckAgain`;

      return /^\s*import\b/.test(from) ? [{ ...place, from: from.trim(), to: `also ${again.trim()}`, getText: () => lines.toSpliced(index, 0, again).join("\n") }] : [];
    }

    return [{ ...place, from: from.trim(), to: "no line", getText: () => lines.toSpliced(index, 1).join("\n") }];
  });

  return [...words, ...removed];
};

/** One of `count` parts that together make every change once. */
export type Share = { readonly index: number; readonly count: number };

const ALL: Share = { index: 0, count: 1 };

const take = <T>(items: readonly T[], { index, count }: Share) => items.filter((_, place) => place % count === index);

/** Keeps the eval short in a large project, and always takes the same places. */
const sample = <T>(items: readonly T[], most: number) => (items.length <= most ? items : Array.from({ length: most }, (_, index) => items[Math.floor((index * items.length) / most)] as T));

const MOST_CHANGES = 600;
/** Also a small file gets some changes. */
const LEAST_IN_FILE = 4;
const MOST_MISTAKES = 400;

/** TypeScript also reads a JSON file with comments or with a comma at the end, and other programs do not. */
const isJson = (text: string) => {
  try {
    JSON.parse(text);

    return true;
  } catch {
    return false;
  }
};

/** Changes the real code, and asks the same question as `check` after each change: what must someone read again? */
export const evaluateCode = ({ project, code, api, ties }: Loaded, share = ALL): CodeResult => {
  const accepted = createEntries(project, code, ties);
  const isIgnored = (path: string) => path !== CONFIG_FILE && project.config.ignore?.some((pattern) => matchPath(path, pattern)) === true;
  const own = code.filter(({ path, rest }) => rest !== null && !isIgnored(path));
  const findText = (path: string) => project.files.find((file) => file.path === path) as SourceFile;

  /** Whether two versions of a file differ only in parts that `wiki.json` leaves out. */
  const isLeftOut = (old: CodeFile, now: CodeFile) => {
    const hashes = new Map(old.symbols.map(({ id, hash }) => [id, hash]));
    const ids = new Set(now.symbols.map(({ id }) => id));
    const changed = [...now.symbols.filter(({ id, hash }) => hashes.get(id) !== hash).map(({ id }) => id), ...[...hashes.keys()].filter((id) => !ids.has(id))];

    return old.rest === now.rest && changed.length > 0 && changed.every((id) => project.config.ignore?.some((pattern) => matchPart(id, pattern)));
  };

  /** What a change of one file leads to. */
  const decide = (after: CodeFile) => {
    const files = code.map((file) => (file.path === after.path ? after : file));
    const now = tieSections(project, files, api);

    return { changes: listChanges(accepted, createEntries(project, files, now), now.symbols), hasProblem: now.problems.some((problem) => !ties.problems.includes(problem)) };
  };

  const isValid = ({ path, isOpaque }: CodeFile, text: string) => {
    if (isOpaque) return false;
    if (path.endsWith(".json") && isJson(findText(path).text) && !isJson(text)) return false;
    if (path.endsWith(".qml")) return canStillOpen(findText(path).text, text);
    if (path !== CONFIG_FILE) return true;
    try {
      readConfig(text);

      return true;
    } catch {
      return false;
    }
  };

  const damages = own.filter(({ isOpaque }) => !isOpaque).map(({ path }) => damageCode(findText(path)));
  const total = damages.reduce((sum, { length }) => sum + length, 0);
  const chosen = take(damages.flatMap((places) => sample(places, Math.max(LEAST_IN_FILE, Math.round((MOST_CHANGES * places.length) / total)))), share);
  const results = { code: { made: 0, unnoticed: [] as string[] }, settings: { made: 0, unnoticed: [] as string[] } };
  const counts: number[] = [];
  let broken = 0;
  let ignored = 0;
  let elsewhere = 0;

  for (const [index, after] of readCode(chosen.map(({ path, getText }) => ({ path, text: getText() }))).entries()) {
    const { path, line, from, to, isImport, getText } = chosen[index] as Damage;
    const before = code.find((file) => file.path === path) as CodeFile;
    const { symbols } = before;
    const isCode = symbols.some((symbol) => symbol.isCode);
    const result = isCode ? results.code : results.settings;

    if (!isValid(after, getText())) {
      broken++;
      continue;
    }

    if (isLeftOut(before, after)) {
      ignored++;
      continue;
    }

    const { changes, hasProblem } = decide(after);
    const sections = changes.filter((change) => change.kind === "section");
    const ids = new Set(sections.flatMap(({ changed, dropped, removed }) => [...[...changed, ...dropped].map(({ id }) => id), ...removed]));
    // A data file has no exact places, and the text around the named parts can be anywhere in its file.
    const isRight = !isCode || isImport || hasProblem || changes.some(({ kind, key }) => kind === "file" && key === path) || symbols.some((symbol) => ids.has(symbol.id) && (symbol.id === path || (symbol.line <= line && line <= symbol.lastLine)));

    result.made++;
    if (path !== CONFIG_FILE) elsewhere++;
    if (isCode) counts.push(sections.length);
    if (changes.length === 0 && !hasProblem) result.unnoticed.push(`${path}:${line} ${from} → ${to}`);
    else if (!isRight) result.unnoticed.push(`${path}:${line} ${from} → ${to} (it counts as a change of ${[...ids].join(", ")})`);
  }

  const opaque = take(own.filter(({ isOpaque }) => isOpaque).map(({ path }) => findText(path)), share);
  const added = readCode(opaque.map(({ path, text }) => ({ path, text: `${text}x` })));

  return { ...results, whole: { made: opaque.length, unnoticed: added.filter((after) => decide(after).changes.length === 0).map(({ path }) => path) }, counts, broken, ignored, isEmpty: elsewhere + opaque.length === 0 };
};

/** Finds the names, types and defaults in the source of a table. The other columns are for people. */
const listCells = (raw: string, { header }: Tokens.Table) => {
  const isDecided = header.map(({ text }, column) => column === 0 || /^(?:type|default|value)$/i.test(text));

  return [...raw.matchAll(/^\|.*$/gm)].slice(2).flatMap(({ 0: row, index }) =>
    [...row.matchAll(/\|((?:\\.|[^|\\])*)/g)].flatMap(({ 1: cell = "", index: start }, column) => {
      const [, word] = isDecided[column] ? (/`([^`]+)`/.exec(cell) ?? []) : [];

      return word === undefined ? [] : [{ index: index + start + 1 + cell.indexOf(word), word }];
    }),
  );
};

type Mistake = { readonly page: Page; readonly key: string; /** The place in the page. */ readonly at: number; readonly from: string; readonly to: string };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A name of the code with one letter more, such as `lengthx` in a table. */
const listWrongCells = (page: Page): readonly Mistake[] =>
  page.sections.flatMap(({ key, blocks }) =>
    blocks.flatMap(({ part, token }) => {
      const raw = page.parts[part] ?? "";
      const start = page.parts.slice(0, part).join("").length;
      const places = token?.type === "table" ? listCells(raw, token) : token ? [...raw.matchAll(/(?<=\n[^\n]*)([A-Za-z][\w-]{2,})(?=[^\n]*\n)/g)].map(({ index, 0: word }) => ({ index, word })) : [];

      return places.map(({ index, word }) => ({ page, key, at: start + index, from: word, to: `${word}x` }));
    }),
  );

/** A word that nothing in the project or the wiki has, so no wrong name or link leads to a real place by chance. */
const findUnused = ({ files, pages, wikiFiles, paths }: Project) => {
  const all = [...files.map(({ text }) => text), ...pages.flatMap(({ parts }) => parts), ...wikiFiles, ...paths].join("\n").toLowerCase();

  for (let count = 1; ; count++) if (!all.includes(`gone${count}`)) return `Gone${count}`;
};

type Attempt = { readonly from: string; readonly to: string; /** Whether the section with the mistake has it in the right place. */ readonly isIn: (section: Section) => boolean };

/**
 * Puts a wrong word in the place of a name, a link or a command. The same word can also be in an example, a quote or the text of a link, so the reader of the page decides which place is the right one.
 */
const createMistake = (page: Page, section: Section, { from, to, isIn }: Attempt): Mistake | null => {
  const text = page.parts.join("");
  const number = page.sections.indexOf(section);

  // A link of a wiki can have spaces, and HTML has another way to write some signs.
  for (const word of new Set([from, from.replaceAll("-", " "), from.replaceAll("&", "&amp;")])) {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      const wrong = readPage(page.name, `${text.slice(0, at)}${to}${text.slice(at + word.length)}`, page.file).sections;
      const own = wrong[number];

      if (wrong.length === page.sections.length && own && isIn(own)) return { page, key: section.key, at, from: word, to };
    }
  }

  return null;
};

/** One wrong name in the text of a section. Nothing compares the names of a section that is not about this code. */
const listWrongNames = ({ marks, codes }: Section, external: readonly string[], unused: string): readonly Attempt[] => {
  const name = marks?.includes("none") ? undefined : codes.find((text) => /^[A-Za-z]\w*(?:\.\w+)*(?:\(.*\))?$/.test(text) && text.length > 3 && !external.includes(text));

  if (name === undefined) return [];

  const to = name.replace(/^[\w.]+/, `$&${unused}`);

  return [{ from: name, to, isIn: (section) => section.codes.includes(to) }];
};

/** A wrong page or file, and a wrong place in it. */
const listWrongLinks = ({ links }: Section, isOwn: (link: string) => boolean, unused: string): readonly Attempt[] =>
  [...new Set(links)].filter(isOwn).flatMap((link) => {
    const [, path = "", query = "", anchor = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(link) ?? [];

    return [
      ...(path === "" ? [] : [`${path.endsWith("/wiki") ? `${path}/${unused}` : path.replace(/\/?$/, unused)}${query}${anchor}`]),
      ...(anchor === "" ? [] : [`${path}${query}${anchor}${/^#L\d/.test(anchor) ? "999999" : unused}`]),
    ].map((to): Attempt => ({ from: link, to, isIn: (section) => section.links.includes(to) }));
  });

/** A call with an option that no program has. */
const listWrongCalls = ({ examples }: Section, commands: readonly string[]): readonly Attempt[] =>
  examples.flatMap(({ language, code }, number) =>
    (isShell(language) ? commands : []).flatMap((name) =>
      [...code.matchAll(new RegExp(`(?<=^\\s*(?:bunx |npx |uvx )?)${escape(name)}(?= )`, "gm"))].map(({ index }): Attempt => {
        const to = `${name} --wiki-check-gone`;
        const wrong = `${code.slice(0, index)}${to}${code.slice(index + name.length)}`;

        return { from: name, to, isIn: (section) => section.examples[number]?.code === wrong };
      }),
    ),
  );

/** Makes mistakes in the parts of the pages that the code decides, and expects that `check` has a problem with each one that nobody can accept. */
export const evaluatePages = (loaded: Loaded, share = ALL): Result => {
  const { project, code, api } = loaded;
  const external = Object.values(project.config.external ?? {}).flat();
  const unused = findUnused(project);
  const untried: string[] = [];
  const mistakes = project.pages.flatMap((page): readonly Mistake[] => [
    ...listWrongCells(page),
    ...page.sections.flatMap((section) =>
      [...listWrongNames(section, external, unused), ...listWrongLinks(section, (link) => isOwnLink(project, link), unused), ...listWrongCalls(section, api.commands.map(({ name }) => name))].flatMap((attempt) => {
        const mistake = createMistake(page, section, attempt);

        if (!mistake) untried.push(`${section.key}: ${attempt.from}`);

        return mistake ?? [];
      }),
    ),
  ]);
  const chosen = take(sample(mistakes, MOST_MISTAKES), share);
  const unnoticed = chosen.filter(({ page, key, at, from, to }) => {
    const text = page.parts.join("");
    const wrong = readPage(page.name, `${text.slice(0, at)}${to}${text.slice(at + from.length)}`, page.file);
    // A mistake in a heading also gives the section another name.
    const name = wrong.sections[page.sections.findIndex((section) => section.key === key)]?.key;
    const changed = { ...project, pages: project.pages.map((other) => (other === page ? wrong : other)) };

    return listProblems({ project: changed, code, api, ties: tieSections(changed, code, api) }).every((problem) => !problem.startsWith(`${name}:`));
  });

  return { made: chosen.length, unnoticed: unnoticed.map(({ key, from, to }) => `${key}: ${from} → ${to}`), untried: [...new Set(untried)] };
};

/** Gives each example a name that does not exist, all in one run, and expects that the check finds each one. */
export const evaluateExamples = async ({ project, api }: Loaded): Promise<Result> => {
  const expected: string[] = [];
  const untried: string[] = [];

  const addMistake = ({ language, code }: Example) => {
    const name = `wikiCheckGone${expected.length}`;

    if (language === "qml") return { name, code: insertAtRoot(code, ` property var ${name}Value: ${name};`) };
    if (/^(?:m?js|jsx|javascript)$/.test(language)) return { name, code: `${code}\nfunction ${name}Test() { return ${name}; }\n` };
    if (/^(?:tsx?|typescript)$/.test(language)) return { name, code: `${code}\nvoid ${name};\n` };

    return null;
  };

  const pages = project.pages.map((page) => ({
    ...page,
    sections: page.sections.map((section) => ({
      ...section,
      examples: section.examples.map((example) => {
        const hasPlace = example.language !== "qml" || canInsertAtRoot(example.code);
        const wrong = hasPlace ? addMistake(example) : null;

        if (!hasPlace) untried.push(`an example of ${section.key}`);

        if (!wrong) return example;
        expected.push(`${wrong.name}|${section.key}`);

        return { ...example, code: wrong.code };
      }),
    })),
  }));

  if (expected.length === 0) return { made: 0, unnoticed: [], untried };

  const { problems } = await checkExamples({ ...project, pages }, api);

  return {
    ...{ made: expected.length, untried },
    unnoticed: expected.flatMap((item) => {
      const [name = "", key = ""] = item.split("|");

      return problems.some((problem) => problem.startsWith(`${key},`) && new RegExp(`\\b${name}\\b`).test(problem)) ? [] : [`${key}: an unknown name in an example`];
    }),
  };
};
