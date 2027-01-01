import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { type Config, readConfig } from "./config.js";
import { type Page, readPage } from "./pages.js";
import { type SourceFile, createHashOf } from "./symbols.js";

export type Project = {
  readonly root: string;
  readonly wikiFolder: string;
  readonly config: Config;
  /** Such as `mateo-m/torph-qml`. */
  readonly repository: string;
  readonly pages: readonly Page[];
  /** The files of the wiki that are not pages. */
  readonly wikiFiles: readonly string[];
  /** The files of the repository that Git knows. */
  readonly files: readonly SourceFile[];
  readonly paths: ReadonlySet<string>;
};

/** The settings of the check. */
export const CONFIG_FILE = "wiki.json";
const LAYOUT_PAGES = ["_Sidebar", "_Footer", "_Header"];
const TEXT_LIMIT = 2_000_000;

/** The start of the names of the files and folders that exist only for a moment. */
export const TEMPORARY_FOLDER = ".wiki-check-";

export const isLayoutPage = (name: string) => LAYOUT_PAGES.includes(name);

const readGit = (folder: string, ...args: string[]) => {
  const { stdout, stderr, success } = Bun.spawnSync(["git", "-C", folder, ...args]);

  if (!success) throw new Error(`git ${args.join(" ")} failed in ${folder}:\n${stderr}`);

  return stdout.toString();
};

export const hasCommonStart = (folder: string, commit: string) => Bun.spawnSync(["git", "-C", folder, "merge-base", "HEAD", commit]).success;

/** The commit that changed a file last, or nothing in a repository without one. */
export const findLastCommit = (folder: string, path: string) => Bun.spawnSync(["git", "-C", folder, "log", "-1", "--format=%h", "--", path]).stdout.toString().trim();

export const runGit = (folder: string, ...args: string[]) => readGit(folder, ...args).trim();

// The name of a file can start with a space.
const listGitFiles = (folder: string, ...args: string[]) => readGit(folder, "ls-files", "-z", ...args).split("\0").filter((path) => path !== "" && existsSync(join(folder, path)) && statSync(join(folder, path)).isFile());

/** The files that Git has or can get. What Git ignores exists only on this computer. */
const listFiles = (folder: string): readonly string[] => [...new Set([...listGitFiles(folder, "--cached"), ...listGitFiles(folder, "--others", "--exclude-standard").filter((path) => !path.startsWith(TEMPORARY_FOLDER))])];

/** The files whose line ends Git never changes, such as the example of a protocol with `-text` in `.gitattributes`. */
const listExact = (folder: string, paths: readonly string[]): ReadonlySet<string> => {
  const { stdout } = Bun.spawnSync(["git", "-C", folder, "check-attr", "-z", "--stdin", "text"], { stdin: Buffer.from(paths.join("\0")) });
  const parts = stdout.toString().split("\0");

  return new Set(parts.filter((_, index) => index % 3 === 0 && parts[index + 2] === "unset"));
};

/** Two different files never have the same text here. */
const readText = (path: string) => {
  const bytes = readFileSync(path);
  const text = bytes.length > TEXT_LIMIT || bytes.includes(0) ? null : decode(bytes);

  // An image or a very large file has no names to find, and a change of it still counts.
  return text ?? `binary ${createHashOf(bytes)}`;
};

const decode = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

const readRepositoryName = (url: string) => /(?:^|[/:])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];

/** `package.json` comes first, because a copy of a repository can have another remote. */
const findRepository = (root: string) => {
  const file = join(root, "package.json");
  const { repository } = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { repository?: string | { url?: string } }) : {};
  const url = (typeof repository === "string" ? repository : repository?.url) ?? runGit(root, "remote", "get-url", "origin");
  const name = readRepositoryName(url);

  if (!name) throw new Error(`This is not the address of a repository on GitHub: ${url}`);

  return name;
};

/** A clone of another wiki can have pages with the same names. */
const checkOrigin = (wikiFolder: string, repository: string) => {
  const { stdout } = Bun.spawnSync(["git", "-C", wikiFolder, "remote", "get-url", "origin"]);
  const url = stdout.toString().trim();
  const name = /github\.com[/:]/i.test(url) ? readRepositoryName(url) : undefined;

  if (name && name.toLowerCase() !== `${repository}.wiki`.toLowerCase()) throw new Error(`${wikiFolder} is a clone of ${name}, and the wiki of this project is ${repository}.wiki`);
};

const PAGE = /\.md$/i;

const readPages = (root: string, wikiFolder: string, wikiFiles: readonly string[]) => {
  const pages = [readPage("README", readFileSync(join(root, "README.md"), "utf8"), join(root, "README.md"))];

  for (const path of wikiFiles.filter((file) => PAGE.test(file))) {
    const name = (path.split("/").at(-1) ?? path).replace(PAGE, "");
    const other = pages.find((page) => page.name.toLowerCase() === name.toLowerCase());

    // The names of the sections have this sign, and no link can reach such a page.
    if (name.includes("#")) throw new Error(`The wiki has ${path}, and the name of a page cannot have a #`);
    // GitHub finds a page by its name, also in a folder.
    if (other) throw new Error(`The wiki has ${path}, and ${other.name === "README" ? "README is the name of the project's own page" : `${other.name} is already the name of ${other.file}`}. Give the page another name.`);
    pages.push(readPage(name, readFileSync(join(wikiFolder, path), "utf8"), join(wikiFolder, path)));
  }

  return pages;
};

export const readProject = (root: string, wikiFolder: string): Project => {
  const repository = findRepository(root);

  if (!existsSync(join(wikiFolder, ".git"))) throw new Error(`There is no wiki in ${wikiFolder}. Clone git@github.com:${repository}.wiki.git there.`);
  checkOrigin(wikiFolder, repository);

  const wikiFiles = listFiles(wikiFolder);
  const paths = listFiles(root);
  const exact = listExact(root, paths);

  return {
    ...{ root, wikiFolder, config: readConfig(readFileSync(join(root, CONFIG_FILE), "utf8")), repository },
    pages: readPages(root, wikiFolder, wikiFiles),
    wikiFiles: wikiFiles.filter((path) => !PAGE.test(path)),
    files: paths.map((path) => {
      const text = readText(join(root, path));

      // Git can give the same file other line ends on another computer.
      return { path, text: exact.has(path) ? text : text.replaceAll("\r\n", "\n") };
    }),
    paths: new Set(paths),
  };
};

/** `package.json#devDependencies` is a part of a file, and also stands for the parts inside it. */
export const matchPart = (id: string, pattern: string) => pattern.includes("#") && (id === pattern || id.startsWith(`${pattern}.`));

export const matchPath = (path: string, pattern: string) => {
  const folder = pattern.replace(/\/$/, "");

  return path === folder || path.startsWith(`${folder}/`) || new Bun.Glob(pattern).match(path);
};
