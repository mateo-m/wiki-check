import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { findWikiFile } from "./compare.js";
import { CONFIG_FILE, type Project, TEMPORARY_FOLDER, matchPath } from "./project.js";
import { type CodeFile, type CodeSymbol, createHashOf } from "./symbols.js";
import type { Ties } from "./ties.js";

export const LOCK_FILE = "wiki.lock.json";

/** The text of a section and the parts of the code that it is about, when someone last read it. */
type Entry = { readonly text: string; readonly code: ReadonlyMap<string, string> };

/** What someone has read. */
export type Entries = {
  /** What each file has outside its parts. */
  readonly files: ReadonlyMap<string, string>;
  readonly sections: ReadonlyMap<string, Entry>;
};

export type Lock = Entries & {
  /** The commit of the wiki that belongs to this code. */
  readonly wiki: string;
};

type LockFile = { readonly wiki: string; readonly files: Readonly<Record<string, string>>; readonly sections: Readonly<Record<string, { readonly text: string; readonly code: Readonly<Record<string, string>> }>> };

export const hasLock = (root: string) => existsSync(join(root, LOCK_FILE));

export const readLock = (root: string): Lock => {
  const file = join(root, LOCK_FILE);

  if (!hasLock(root)) return { wiki: "", files: new Map(), sections: new Map() };
  try {
    const { wiki, files, sections } = JSON.parse(readFileSync(file, "utf8")) as LockFile;

    if (typeof wiki !== "string") throw new Error("It names no commit of the wiki.");

    return { wiki, files: new Map(Object.entries(files)), sections: new Map(Object.entries(sections).map(([key, { text, code }]) => [key, { text, code: new Map(Object.entries(code)) }])) };
  } catch (error) {
    throw new Error(`${LOCK_FILE} is damaged. Take it from Git again with \`git checkout ${LOCK_FILE}\`. (${error instanceof Error ? error.message : error})`);
  }
};

/** A stop in the middle leaves the old file, and not half of the new one. */
export const writeWhole = (file: string, text: string) => {
  const next = join(dirname(file), `${TEMPORARY_FOLDER}${crypto.randomUUID()}`);

  try {
    writeFileSync(next, text, { flag: "wx" });
    renameSync(next, file);
  } finally {
    rmSync(next, { force: true });
  }
};

const sortEntries = <T>(items: ReadonlyMap<string, T>) => Object.fromEntries([...items].sort(([a], [b]) => (a < b ? -1 : 1)));

export const writeLock = (root: string, { wiki, files, sections }: Lock) => {
  const written: LockFile = { wiki, files: sortEntries(files), sections: sortEntries(new Map([...sections].map(([key, { text, code }]) => [key, { text, code: sortEntries(code) }]))) };

  writeWhole(join(root, LOCK_FILE), `${JSON.stringify(written, null, 1)}\n`);
};

export const createEntries = (project: Project, code: readonly CodeFile[], ties: Ties): Entries => {
  const sections = project.pages.flatMap((page) => page.sections).filter(({ key }) => ties.sections.has(key));
  // The settings decide what the check leaves out, so they cannot leave out themselves.
  const isIgnored = (path: string) => path !== CONFIG_FILE && (project.config.ignore?.some((pattern) => matchPath(path, pattern)) ?? false);
  // A picture in the wiki says something too, and the text has only its name.
  const listPictures = (links: readonly string[]) => links.flatMap((link) => findWikiFile(project, link) ?? []).map((path) => createHashOf(readFileSync(join(project.wikiFolder, path))));

  return {
    files: new Map(code.flatMap(({ path, rest }) => (rest === null || isIgnored(path) ? [] : [[path, rest] as const]))),
    sections: new Map(
      sections.map(({ key, text, links }) => [
        key,
        { text: createHashOf([text.trimEnd(), ...listPictures(links)].join("\0")), code: new Map([...(ties.sections.get(key)?.keys() ?? [])].map((id) => [id, ties.symbols.get(id)?.hash ?? ""])) },
      ]),
    ),
  };
};

type State = "new" | "gone" | "changed";

export type FileChange = { readonly kind: "file"; readonly key: string; readonly state: State };

export type SectionChange = {
  readonly kind: "section";
  readonly key: string;
  readonly state: State;
  readonly hasNewText: boolean;
  readonly changed: readonly CodeSymbol[];
  readonly added: readonly CodeSymbol[];
  /** Parts that the code still has, and that the section no longer says anything about. */
  readonly dropped: readonly CodeSymbol[];
  /** The names of the parts that the code no longer has. */
  readonly removed: readonly string[];
};

export type Change = FileChange | SectionChange;

const listFileChanges = (old: Entries, now: Entries): readonly FileChange[] => {
  const listShown = ({ sections }: Entries) => new Set([...sections.values()].flatMap(({ code }) => [...code.keys()].map((id) => id.split("#")[0])));
  const shownNow = listShown(now);
  const shownBefore = listShown(old);

  return [
    // The sections about a new file or a file that is gone already name it.
    ...[...now.files].flatMap(([key, rest]): readonly FileChange[] => {
      const before = old.files.get(key);

      return before === undefined ? (shownNow.has(key) ? [] : [{ kind: "file", key, state: "new" }]) : before === rest ? [] : [{ kind: "file", key, state: "changed" }];
    }),
    ...[...old.files.keys()].filter((key) => !now.files.has(key) && !shownBefore.has(key)).map((key): FileChange => ({ kind: "file", key, state: "gone" })),
  ];
};

const listSectionChanges = (old: Entries, now: Entries, symbols: Ties["symbols"]): readonly SectionChange[] => {
  const nothing = { hasNewText: true, changed: [], added: [], dropped: [], removed: [] };
  const find = (ids: readonly string[]) => ids.flatMap((id) => symbols.get(id) ?? []);

  return [
    ...[...now.sections].flatMap(([key, { text, code }]): readonly SectionChange[] => {
      const before = old.sections.get(key);

      if (!before) return [{ kind: "section", key, state: "new", ...nothing }];

      const changed = find([...code.keys()].filter((id) => before.code.has(id) && before.code.get(id) !== code.get(id)));
      const added = find([...code.keys()].filter((id) => !before.code.has(id)));
      const lost = [...before.code.keys()].filter((id) => !code.has(id));
      const hasNewText = before.text !== text;

      return hasNewText || changed.length + added.length + lost.length > 0
        ? [{ kind: "section", key, state: "changed", hasNewText, changed, added, dropped: find(lost), removed: lost.filter((id) => !symbols.has(id)) }]
        : [];
    }),
    ...[...old.sections.keys()].filter((key) => !now.sections.has(key)).map((key): SectionChange => ({ kind: "section", key, state: "gone", ...nothing })),
  ];
};

/** Lists the sections and files that nobody has read since they changed. */
export const listChanges = (old: Entries, now: Entries, symbols: Ties["symbols"]): readonly Change[] => [...listSectionChanges(old, now, symbols), ...listFileChanges(old, now)];

/** Takes the new entries of these changes, and keeps the old ones of the others. */
export const acceptChanges = (old: Entries, now: Entries, accepted: readonly Change[], waiting: readonly Change[]): Entries => {
  const keep = <T>(before: ReadonlyMap<string, T>, after: ReadonlyMap<string, T>, kind: Change["kind"]) => {
    const waits = new Set(waiting.filter((change) => change.kind === kind && !accepted.includes(change)).map(({ key }) => key));

    return new Map([...[...after].filter(([key]) => !waits.has(key)), ...[...before].filter(([key]) => waits.has(key))]);
  };

  return { files: keep(old.files, now.files, "file"), sections: keep(old.sections, now.sections, "section") };
};
