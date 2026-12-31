import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { type Page, readPage } from "./markdown.js";
import type { SurfaceSource } from "./surface.js";

export type Fact = {
  readonly page: string;
  /** An exact text of the page, such as `400 ms`. */
  readonly says: string;
  readonly file: string;
  /** An exact text of the file, such as `var duration = 400`. */
  readonly code: string;
};

export type Config = {
  /** The files that each page describes, as glob patterns. `README` is the README of the repository. */
  readonly pages: Readonly<Record<string, readonly string[]>>;
  /** Patterns of the files that at least one page must describe. */
  readonly code: readonly string[];
  readonly surface: readonly SurfaceSource[];
  /** Names that the code has and that users must not use, such as `Travel.ready`. */
  readonly internal?: readonly string[];
  /** Members that come from a type of Qt, such as `Travel.running`. */
  readonly inherited?: readonly string[];
  /** Names in the pages that come from other software, such as `toLocaleString`. `Home/*` stands for all names of a page. */
  readonly external?: readonly string[];
  /** Sentences that no table can hold. Each one ties words of a page to the code that makes them true. */
  readonly facts?: readonly Fact[];
  readonly qml?: {
    /** Lines in front of an example without imports. */
    readonly header: string;
    /** Folders that the examples import: the name in the example, and the folder in the repository. */
    readonly folders: Readonly<Record<string, string>>;
    /** A folder with stand-ins for QML modules that a computer does not have, such as `fbx.application`. */
    readonly standIns?: string;
  };
};

export type Project = {
  readonly root: string;
  readonly wikiFolder: string;
  readonly config: Config;
  /** Such as `mateo-m/torph-qml`. */
  readonly repository: string;
  readonly packageName: string;
  readonly pages: readonly Page[];
  /** The files of the repository that Git knows. */
  readonly files: readonly string[];
};

export type Lock = {
  readonly wiki: string;
  readonly pages: Readonly<Record<string, string>>;
  /** The pages that a model read, with the hash that they had then. */
  readonly readByModel?: Readonly<Record<string, string>>;
};

export const LOCK_FILE = "wiki.lock.json";

const LAYOUT_PAGES = ["_Sidebar", "_Footer"];

export const isLayout = (name: string) => LAYOUT_PAGES.includes(name);

export const runGit = (folder: string, ...args: string[]) => {
  const { stdout, stderr, success } = Bun.spawnSync(["git", "-C", folder, ...args]);

  if (!success) throw new Error(`git ${args.join(" ")} failed in ${folder}:\n${stderr}`);

  return stdout.toString().trim();
};

export const readProject = (root: string, wikiFolder: string): Project => {
  const config = JSON.parse(readFileSync(join(root, "wiki.json"), "utf8")) as Config;
  const { name, repository } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    name: string;
    repository: { url: string };
  };
  const [, slug] = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(repository.url) ?? [];

  if (!slug) throw new Error("package.json has no GitHub repository");
  if (!existsSync(wikiFolder)) throw new Error(`There is no wiki in ${wikiFolder}. Clone git@github.com:${slug}.wiki.git there.`);

  const wikiPages = readdirSync(wikiFolder)
    .filter((file) => file.endsWith(".md"))
    .map((file) => readPage(file.slice(0, -3), readFileSync(join(wikiFolder, file), "utf8")));

  return {
    ...{ root, wikiFolder, config, repository: slug, packageName: name },
    pages: [readPage("README", readFileSync(join(root, "README.md"), "utf8")), ...wikiPages],
    files: runGit(root, "ls-files", "--cached", "--others", "--exclude-standard")
      .split("\n")
      .filter((file) => existsSync(join(root, file))),
  };
};

export const matchFiles = (files: readonly string[], patterns: readonly string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));

  return files.filter((file) => globs.some((glob) => glob.match(file)));
};

export const readSources = ({ root, config, files }: Project, page: string) =>
  matchFiles(files, config.pages[page] ?? [])
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n") }));

/** Changes when the page changes, or when a file that it describes changes. */
export const hashPage = (project: Project, page: Page) => {
  const hash = createHash("sha256").update(page.text.replaceAll("\r\n", "\n"));

  for (const { path, text } of readSources(project, page.name)) hash.update(`\0${path}\0${text}`);

  return hash.digest("hex").slice(0, 24);
};

export const readLock = (root: string): Lock => {
  const file = join(root, LOCK_FILE);

  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Lock) : { wiki: "", pages: {} };
};
