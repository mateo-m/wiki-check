import type { Tokens } from "marked";

import type { Api } from "./api.js";
import { checkLinks, updatePages } from "./compare.js";
import { checkExamples } from "./examples.js";
import { type Example, readPage } from "./pages.js";
import type { Project } from "./project.js";
import { type CodeFile, type SourceFile, readCode } from "./symbols.js";
import { type Ties, tieSections } from "./ties.js";
import { tokenize } from "./tokens.js";

type Damage = { readonly line: number; readonly from: string; readonly to: string; readonly text: string; /** An import counts where the code uses it. */ readonly isImport: boolean };

export type CodeResult = {
  readonly damaged: number;
  readonly unnoticed: readonly string[];
  /** The number of sections that one change sends someone to, for each change. */
  readonly counts: readonly number[];
  /** Changes that leave no valid file, so no reader could have seen them. */
  readonly broken: number;
  /** The files that count only as a whole. */
  readonly whole: readonly string[];
};

export type PageResult = { readonly damaged: number; readonly unnoticed: readonly string[] };

const TEXTS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/;
const PYTHON_COMMENT = /(?<comment>#[^\n]*|"""[^]*?"""|'''[^]*?''')/;
const HASH_COMMENT = /(?<comment>(?<!\S)#[^\n]*)/;
const ONLY_COMMENTS = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[^]*?\*\/)*$/;
const PARTS = /\b0[xX][\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?\b|===|!==|=>|==|!=|<=|>=|&&|\|\||\b(?:true|false|True|False|and|or)\b|[A-Za-z_$][\w$]*|[<>+*%-]/;
/** The names can stand on their own lines between brackets. */
const IMPORT = /^[ \t]*(?:import|from|\.import|\.pragma|pragma)\b(?:[^\n;({]*[({][^)}]*[)}])?/gm;
const SWAPS: Readonly<Record<string, string>> = {
  ...{ "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<=": ">", ">=": "<", "&&": "||", "||": "&&", "<": ">=", ">": "<=", "+": "-", "-": "+", "*": "+", "%": "*" },
  ...{ true: "false", false: "true", True: "False", False: "True", and: "or", or: "and" },
};

const damage = (part: string): string | null => {
  if (Object.hasOwn(SWAPS, part)) return SWAPS[part] ?? null;
  if (/^\d/.test(part)) return `${part}1`;
  if (/^["']/.test(part)) return `${part.slice(0, -1)}x${part.at(-1)}`;

  return /^[A-Za-z_$]/.test(part) ? `${part}X` : null;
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

  for (const token of [...tokenize(text), { start: text.length, end: text.length }]) {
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
const damageCode = ({ path, text }: SourceFile): readonly Damage[] => {
  const clean = hideComments(path, text);
  const lines = text.split("\n");
  const findLine = (index: number) => text.slice(0, index).split("\n").length;
  const imports = [...text.matchAll(IMPORT)].map(({ 0: found, index }) => ({ first: findLine(index), last: findLine(index + found.length) }));
  const isImport = (line: number) => imports.some(({ first, last }) => first <= line && line <= last);
  const words = [...clean.matchAll(new RegExp(`${TEXTS.source}|${PARTS.source}`, "g"))].flatMap(({ 0: from, index }) => {
    // Each release changes the version, so the lock leaves it out on purpose.
    const isVersion = /(?:^|\/)(?:package\.json|pyproject\.toml)$/.test(path) && /\bversion"?\s*[:=]\s*$/.test(text.slice(0, index));
    const to = isVersion ? null : damage(from);
    const line = findLine(index);

    return to === null ? [] : [{ line, from, to, isImport: isImport(line), text: `${text.slice(0, index)}${to}${text.slice(index + from.length)}` }];
  });
  const cleanLines = clean.split("\n");
  const removed = lines.flatMap((from, index) => {
    if (!/\w/.test(cleanLines[index] ?? "")) return [];

    return [{ line: index + 1, from: from.trim(), to: "no line", isImport: isImport(index + 1), text: lines.filter((_, other) => other !== index).join("\n") }];
  });

  return [...words, ...removed];
};

/** Keeps the eval short in a large project, and always takes the same places. */
const sample = <T>(items: readonly T[], most: number) => (items.length <= most ? items : Array.from({ length: most }, (_, index) => items[Math.floor((index * items.length) / most)] as T));

const MOST_IN_FILE = 500;

/** Changes the real code, and counts the sections that each change reaches. */
export const evaluateCode = (code: readonly CodeFile[], files: readonly SourceFile[], ties: Ties, isIgnored: (id: string) => boolean): CodeResult => {
  const readers = new Map<string, string[]>();
  const unnoticed: string[] = [];
  const counts: number[] = [];
  const whole: string[] = [];
  let broken = 0;

  for (const [key, ids] of ties.sections) for (const id of ids.keys()) readers.set(id, [...(readers.get(id) ?? []), key]);

  for (const file of files) {
    const before = code.find(({ path }) => path === file.path);

    if (isIgnored(file.path) || !before || before.symbols.length === 0) continue;
    if (before.isOpaque) {
      whole.push(file.path);
      continue;
    }

    const damages = sample(damageCode(file), MOST_IN_FILE);
    const isCode = before.symbols.some((symbol) => symbol.isCode);

    for (const [index, after] of readCode(damages.map(({ text }) => ({ path: file.path, text }))).entries()) {
      if (after.isOpaque) {
        broken++;
        continue;
      }

      const { line, from, to, isImport } = damages[index] as Damage;
      const hashes = new Map(after.symbols.map(({ id, hash }) => [id, hash]));
      const changed = before.symbols.filter(({ id, hash }) => hashes.get(id) !== hash);

      if (changed.length > 0 && changed.every(({ id }) => isIgnored(id))) continue;

      const sections = new Set(changed.flatMap(({ id }) => readers.get(id) ?? []));
      // A data file has no exact places, and the text around the named parts can be anywhere in its file.
      const isRight = !isCode || isImport || changed.some((symbol) => symbol.id === file.path || (symbol.line <= line && line <= symbol.lastLine));

      counts.push(sections.size);
      if (sections.size === 0) unnoticed.push(`${file.path}:${line} ${from} → ${to}`);
      else if (!isRight) unnoticed.push(`${file.path}:${line} ${from} → ${to} (it counts as a change of ${changed.map(({ name }) => name).join(", ")})`);
    }
  }

  return { damaged: counts.length, unnoticed, counts, broken, whole };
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

/** Makes mistakes in the parts of the pages that the code decides, and expects an error for each one, also after an accept. */
export const evaluatePages = (project: Project, code: readonly CodeFile[], api: Api): PageResult => {
  const unnoticed: string[] = [];
  let damaged = 0;

  for (const page of project.pages) {
    for (const { key, blocks } of page.sections) {
      for (const { part, token } of blocks) {
        const raw = page.parts[part] ?? "";
        const places = token?.type === "table" ? listCells(raw, token) : [...raw.matchAll(/(?<=\n[^\n]*)([A-Za-z][\w-]{2,})(?=[^\n]*\n)/g)].map(({ index, 0: word }) => ({ index, word }));

        for (const { index, word } of places) {
          const at = index + word.length;
          const text = page.parts.map((other, place) => (place === part ? `${raw.slice(0, at)}x${raw.slice(at)}` : other)).join("");
          const pages = project.pages.map((other) => (other === page ? readPage(page.name, text) : other));

          damaged++;
          if (updatePages({ ...project, pages }, api).problems.length === 0) unnoticed.push(`${key}: ${word} → ${word}x`);
        }
      }
    }
  }

  // A wrong name in the text of each section, one for each section to keep the eval short. Nothing compares the names of a section that is not about this code.
  for (const page of project.pages) {
    for (const section of page.sections.filter(({ marks }) => !marks?.includes("none"))) {
      const word = section.codes.find((text) => /^[A-Za-z]\w*(?:\.\w+)*(?:\(.*\))?$/.test(text) && text.length > 3 && !Object.values(project.config.external ?? {}).flat().some((name) => name === text));

      if (!word) continue;

      const wrong = word.replace(/^[\w.]+/, "$&Xq");
      const sections = page.sections.map((other) => (other === section ? { ...other, codes: other.codes.map((text) => (text === word ? wrong : text)) } : other));
      const { problems } = tieSections({ ...project, pages: [{ ...page, sections }] }, code, api);

      damaged++;
      if (!problems.some((problem) => problem.includes(`\`${wrong}\``))) unnoticed.push(`${section.key}: ${word} → ${wrong}`);
    }
  }

  for (const page of project.pages) {
    for (const section of page.sections) {
      for (const link of new Set(section.links)) {
        const wrong = link.endsWith("/wiki") ? `${link}/Gone` : link.replace(/[^#]+$|#$/, "$&-gone");
        const sections = page.sections.map((other) => (other === section ? { ...other, links: [wrong] } : other));

        // An address of another website can only be tried, and that is no work for this check.
        if (!isOwnLink(project, link)) continue;
        damaged++;
        if (!checkLinks({ ...project, pages: [...project.pages.filter((other) => other !== page), { ...page, sections }] }).some((problem) => problem.includes(wrong))) unnoticed.push(`${section.key}: ${link} → ${wrong}`);
      }
    }
  }

  return { damaged, unnoticed };
};

const isOwnLink = ({ repository }: Project, link: string) => !/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(link) || new RegExp(`^https://(?:github\\.com/${repository}/(?:(?:blob|tree|raw)/main|wiki)|raw\\.githubusercontent\\.com/${repository}/)`, "i").test(link);

/** Gives each example a name that does not exist, all in one run, and expects that the check finds each one. */
export const evaluateExamples = async (project: Project, api: Api): Promise<PageResult> => {
  const expected: string[] = [];

  const addMistake = ({ language, code }: Example) => {
    const name = `wikiCheckGone${expected.length}`;

    if (language === "qml") return { name, code: code.replace(/\{/, `{ property var ${name}Value: ${name}`.concat(";")) };
    if (/^(?:m?js|jsx|javascript)$/.test(language)) return { name, code: `${code}\nfunction ${name}Test() { return ${name}; }\n` };
    if (/^(?:tsx?|typescript)$/.test(language)) return { name, code: `${code}\nvoid ${name};\n` };

    return null;
  };

  const pages = project.pages.map((page) => ({
    ...page,
    sections: page.sections.map((section) => ({
      ...section,
      examples: section.examples.map((example) => {
        const wrong = example.code.includes("{") || example.language !== "qml" ? addMistake(example) : null;

        if (!wrong) return example;
        expected.push(`${wrong.name}|${section.key}`);

        return { ...example, code: wrong.code };
      }),
    })),
  }));

  if (expected.length === 0) return { damaged: 0, unnoticed: [] };

  const { problems } = await checkExamples({ ...project, pages }, api);

  return {
    damaged: expected.length,
    unnoticed: expected.flatMap((item) => {
      const [name = "", key = ""] = item.split("|");

      return problems.some((problem) => problem.startsWith(`${key},`) && new RegExp(`\\b${name}\\b`).test(problem)) ? [] : [`${key}: an unknown name in an example`];
    }),
  };
};
