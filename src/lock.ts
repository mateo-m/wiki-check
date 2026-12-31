import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Project } from "./project.js";
import type { CodeSymbol } from "./symbols.js";
import { createHashOf } from "./symbols.js";
import type { Ties } from "./ties.js";

export const LOCK_FILE = "wiki.lock.json";
/** The settings decide what the check leaves out, so someone reads a change of them too. */
export const CONFIG_FILE = "wiki.json";

type Entry = { readonly text: string; readonly code: Readonly<Record<string, string>> };

export type Lock = {
  /** The commit of the wiki that belongs to this code. */
  readonly wiki: string;
  readonly sections: Readonly<Record<string, Entry>>;
};

export const readLock = (root: string): Lock => {
  const file = join(root, LOCK_FILE);

  if (!existsSync(file)) return { wiki: "", sections: {} };
  try {
    const { wiki = "", sections = {} } = JSON.parse(readFileSync(file, "utf8")) as Partial<Lock>;

    return { wiki, sections };
  } catch (error) {
    throw new Error(`${LOCK_FILE} is damaged. Take it from Git again with \`git checkout ${LOCK_FILE}\`. (${error instanceof Error ? error.message : error})`);
  }
};

/** A stop in the middle leaves the old file, and not half of the new one. */
export const writeWhole = (file: string, text: string) => {
  const next = `${file}.new`;

  writeFileSync(next, text);
  renameSync(next, file);
};

export const writeLock = (root: string, { wiki, sections }: Lock) => {
  const sorted = Object.fromEntries(Object.entries(sections).sort(([a], [b]) => (a < b ? -1 : 1)));

  writeWhole(join(root, LOCK_FILE), `${JSON.stringify({ wiki, sections: sorted }, null, 1)}\n`);
};

const listCode = ({ symbols, sections }: Ties, key: string) =>
  Object.fromEntries([...(sections.get(key)?.keys() ?? [])].sort().map((id) => [id, symbols.get(id)?.hash ?? ""]));

export const createEntries = ({ pages, config }: Pick<Project, "pages" | "config">, ties: Ties): Readonly<Record<string, Entry>> => ({
  [CONFIG_FILE]: { text: createHashOf(JSON.stringify(config)), code: {} },
  ...Object.fromEntries(pages.flatMap(({ sections }) => sections).filter(({ key }) => ties.sections.has(key)).map(({ key, text }) => [key, { text: createHashOf(text.trim()), code: listCode(ties, key) }])),
});

export type Change = {
  readonly key: string;
  readonly kind: "new" | "gone" | "changed";
  readonly hasNewText: boolean;
  readonly changed: readonly CodeSymbol[];
  readonly added: readonly CodeSymbol[];
  readonly removed: readonly string[];
};

/** Lists the sections that nobody has read since their text or their code changed. */
export const listChanges = (old: Lock["sections"], now: Lock["sections"], symbols: Ties["symbols"]): readonly Change[] => {
  const find = (ids: readonly string[]) => ids.flatMap((id) => symbols.get(id) ?? []);

  return [
    ...Object.entries(now).flatMap(([key, { text, code }]): readonly Change[] => {
      const before = Object.hasOwn(old, key) ? old[key] : undefined;

      if (!before) return [{ key, kind: "new", hasNewText: true, changed: [], added: [], removed: [] }];

      const changed = find(Object.keys(code).filter((id) => before.code[id] !== undefined && before.code[id] !== code[id]));
      const added = find(Object.keys(code).filter((id) => before.code[id] === undefined));
      const removed = Object.keys(before.code).filter((id) => code[id] === undefined);
      const hasNewText = before.text !== text;

      return hasNewText || changed.length + added.length + removed.length > 0 ? [{ key, kind: "changed", hasNewText, changed, added, removed }] : [];
    }),
    ...Object.keys(old).filter((key) => !Object.hasOwn(now, key)).map((key): Change => ({ key, kind: "gone", hasNewText: true, changed: [], added: [], removed: [] })),
  ];
};
