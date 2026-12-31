import type { Tokens } from "marked";

import type { Api } from "./api.js";
import { updatePages } from "./compare.js";
import { readPage } from "./pages.js";
import type { Project } from "./project.js";
import { type CodeFile, type SourceFile, readCode } from "./symbols.js";
import { type Ties, tieSections } from "./ties.js";

type Damage = { readonly line: number; readonly from: string; readonly to: string; readonly text: string };

export type CodeResult = {
  readonly damaged: number;
  readonly unnoticed: readonly string[];
  /** The number of sections that one change sends someone to, for each change. */
  readonly counts: readonly number[];
};

export type PageResult = { readonly damaged: number; readonly unnoticed: readonly string[] };

const COMMENTS: Readonly<Record<string, RegExp>> = { py: /#[^\n]*|"""[^]*?"""|'''[^]*?'''/, js: /\/\*[^]*?\*\/|\/\/[^\n]*/ };
const PARTS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b0[xX][\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?\b|===|!==|=>|==|!=|<=|>=|&&|\|\||\b(?:true|false|True|False|and|or)\b|[A-Za-z_$][\w$]*|[<>+*%-]/;
const SWAPS: Readonly<Record<string, string>> = {
  ...{ "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<=": ">", ">=": "<", "&&": "||", "||": "&&", "<": ">=", ">": "<=", "+": "-", "-": "+", "*": "+", "%": "*" },
  ...{ true: "false", false: "true", True: "False", False: "True", and: "or", or: "and" },
};

const damage = (part: string): string | null => {
  if (SWAPS[part]) return SWAPS[part];
  if (/^\d/.test(part)) return `${part}1`;
  if (/^["']/.test(part)) return `${part.slice(0, -1)}x${part.at(-1)}`;

  return /^[A-Za-z_$]/.test(part) ? `${part}X` : null;
};

/**
 * Makes one mistake after the other in a file. It finds the places with its own pattern, and not with the readers of
 * the code, so it also reaches the places that a reader misses.
 */
const damageCode = ({ path, text }: SourceFile): readonly Damage[] => {
  const comments = COMMENTS[path.endsWith(".py") ? "py" : "js"] as RegExp;
  const pattern = new RegExp(`(?<comment>${comments.source})|(?<skipped>^[ \\t]*(?:import|from|\\.import|\\.pragma)\\b[^\\n]*|\\bid:\\s*\\w+)|${PARTS.source}`, "gm");

  return [...text.matchAll(pattern)].flatMap(({ 0: from, index, groups }) => {
    const to = groups?.comment === undefined && groups?.skipped === undefined ? damage(from) : null;

    return to === null ? [] : [{ line: text.slice(0, index).split("\n").length, from, to, text: `${text.slice(0, index)}${to}${text.slice(index + from.length)}` }];
  });
};

/** Keeps the eval short in a large project, and always takes the same places. */
const sample = <T>(items: readonly T[], most: number) => (items.length <= most ? items : Array.from({ length: most }, (_, index) => items[Math.floor((index * items.length) / most)] as T));

const MOST_IN_FILE = 400;

/** Changes the real code, and counts the sections that each change reaches. */
export const evaluateCode = (code: readonly CodeFile[], files: readonly SourceFile[], ties: Ties, isIgnored: (path: string) => boolean): CodeResult => {
  const clean = new Map(code.map((file) => [file.path, new Map(file.symbols.map(({ id, hash }) => [id, hash]))]));
  const readers = new Map<string, string[]>();
  const unnoticed: string[] = [];
  const counts: number[] = [];

  for (const [key, ids] of ties.sections) for (const id of ids) readers.set(id, [...(readers.get(id) ?? []), key]);

  for (const file of files) {
    if (isIgnored(file.path) || !code.find(({ path }) => path === file.path)?.symbols.some(({ isCode }) => isCode)) continue;

    const damages = sample(damageCode(file), MOST_IN_FILE);
    const before = clean.get(file.path) ?? new Map<string, string>();

    for (const [index, { symbols }] of readCode(damages.map(({ text }) => ({ path: file.path, text }))).entries()) {
      const after = new Map(symbols.map(({ id, hash }) => [id, hash]));
      const changed = [...before].filter(([id, hash]) => after.get(id) !== hash).map(([id]) => id);
      const sections = new Set(changed.flatMap((id) => readers.get(id) ?? []));
      const { line, from, to } = damages[index] as Damage;

      counts.push(sections.size);
      if (sections.size === 0) unnoticed.push(`${file.path}:${line} ${from} → ${to}`);
    }
  }

  return { damaged: counts.length, unnoticed, counts };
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

  return { damaged, unnoticed };
};
