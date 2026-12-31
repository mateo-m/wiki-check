import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import type { Config } from "./config.js";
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

const KEYS = new Set(["api", "ignore", "internal", "external", "examples"]);
const EXAMPLE_KEYS = new Set(["header", "folders", "values", "standIns", "unchecked"]);
const LAYOUT_PAGES = ["_Sidebar", "_Footer", "_Header"];
const TEXT_LIMIT = 2_000_000;

export const isLayoutPage = (name: string) => LAYOUT_PAGES.includes(name);

export const runGit = (folder: string, ...args: string[]) => {
  const { stdout, stderr, success } = Bun.spawnSync(["git", "-C", folder, ...args]);

  if (!success) throw new Error(`git ${args.join(" ")} failed in ${folder}:\n${stderr}`);

  return stdout.toString().trim();
};

const listFiles = (folder: string, ...args: string[]) => runGit(folder, "ls-files", "-z", ...args).split("\0").filter((path) => path !== "" && existsSync(join(folder, path)) && statSync(join(folder, path)).isFile());

const readConfig = (root: string): Config => {
  const config = JSON.parse(readFileSync(join(root, "wiki.json"), "utf8")) as Config;
  const unknown = [...Object.keys(config).filter((key) => !KEYS.has(key)), ...Object.keys(config.examples ?? {}).filter((key) => !EXAMPLE_KEYS.has(key)).map((key) => `examples.${key}`)];

  if (unknown.length > 0) throw new Error(`wiki.json has the unknown keys ${unknown.join(", ")}. It can have ${[...KEYS].join(", ")}, and examples can have ${[...EXAMPLE_KEYS].join(", ")}.`);

  return config;
};

const readText = (path: string) => {
  const bytes = readFileSync(path);

  // An image or a very large file has no names to find, and a change of it still counts.
  return bytes.length > TEXT_LIMIT || bytes.includes(0) ? `binary ${createHashOf(bytes)}` : bytes.toString("utf8");
};

/** `package.json` comes first, because a copy of a repository can have another remote. */
const findRepository = (root: string) => {
  const file = join(root, "package.json");
  const { repository } = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { repository?: string | { url?: string } }) : {};
  const url = (typeof repository === "string" ? repository : repository?.url) ?? runGit(root, "remote", "get-url", "origin");
  const [, name] = /(?:^|[/:])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url) ?? [];

  if (!name) throw new Error(`This is not the address of a repository on GitHub: ${url}`);

  return name;
};

export const readProject = (root: string, wikiFolder: string): Project => {
  const repository = findRepository(root);

  if (!existsSync(join(wikiFolder, ".git"))) throw new Error(`There is no wiki in ${wikiFolder}. Clone git@github.com:${repository}.wiki.git there.`);

  const wikiFiles = readdirSync(wikiFolder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(wikiFolder.length + 1).replaceAll("\\", "/"))
    .filter((path) => !/^\.git(?:$|\/)/.test(path));
  const paths = listFiles(root, "--cached", "--others", "--exclude-standard");

  return {
    ...{ root, wikiFolder, config: readConfig(root), repository },
    pages: [
      readPage("README", readFileSync(join(root, "README.md"), "utf8")),
      ...wikiFiles.filter((path) => path.endsWith(".md")).map((path) => readPage((path.split("/").at(-1) ?? path).slice(0, -3), readFileSync(join(wikiFolder, path), "utf8"))),
    ],
    wikiFiles: wikiFiles.filter((path) => !path.endsWith(".md")),
    files: paths.map((path) => ({ path, text: readText(join(root, path)) })),
    paths: new Set(paths),
  };
};

export const matchPath = (path: string, pattern: string) => {
  const folder = pattern.replace(/\/$/, "");

  return path === folder || path.startsWith(`${folder}/`) || new Bun.Glob(pattern).match(path);
};
