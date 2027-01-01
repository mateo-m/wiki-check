import { basename, posix } from "node:path";

import { type Api, readApi } from "./api.js";
import { checkFiles, checkLinks, checkVersions, updatePages } from "./compare.js";
import { createEntries, listChanges, readLock } from "./lock.js";
import { type Project, matchPath, readProject } from "./project.js";
import { type CodeFile, readCode } from "./symbols.js";
import { type Ties, tieSections } from "./ties.js";
import { readCall, readWords, splitCommands } from "./usage.js";

export type Loaded = { readonly project: Project; readonly code: readonly CodeFile[]; readonly api: Api; readonly ties: Ties };

export const load = (root: string, wikiFolder: string): Loaded => {
  const project = readProject(root, wikiFolder);
  const code = readCode(project.files);
  const api = readApi(root, project.files, project.config.api ?? []);

  return { project, code, api, ties: tieSections(project, code, api) };
};

const listUnread = ({ project: { config }, code }: Loaded) =>
  code.flatMap(({ path, problem }) => (problem && !config.ignore?.some((pattern) => matchPath(path, pattern)) ? [`${path}: ${problem}`] : []));

/** The scripts that make what the users of a package get. */
const BUILDS = /^(?:(?:pre|post)?(?:build|pack|install|publish)|prepare|prepublishOnly)(?::|$)/;

/** The scripts that a line of `package.json` starts, and the words that can be files. A program such as `concurrently` gets whole commands as one word. */
const readBuild = (line: string): { readonly scripts: readonly string[]; readonly words: readonly string[] } => {
  const calls = splitCommands(line).map((command) => ({ call: readCall(command), words: readWords(command) }));
  const inner = calls.flatMap(({ words }) => words.filter((word) => /\s/.test(word)).map(readBuild));

  return {
    scripts: [...calls.flatMap(({ call }) => (call.isScript ? [call.name] : [])), ...inner.flatMap(({ scripts }) => scripts)],
    words: [...calls.flatMap(({ words }) => words.flatMap((word) => [word, word.replace(/^-[^=]*=/, "")])), ...inner.flatMap(({ words }) => words)],
  };
};

/** What a build runs or reads decides what users get, so no change there may go unseen. */
const listHiddenBuilds = ({ config, files, paths }: Project) => {
  const isHidden = (path: string) => config.ignore?.some((pattern) => matchPath(path, pattern)) ?? false;

  return files.filter(({ path }) => basename(path) === "package.json" && !isHidden(path)).flatMap(({ path, text }) => {
    const { scripts = {} } = JSON.parse(text) as { scripts?: Readonly<Record<string, string>> };
    const names = new Set(Object.keys(scripts).filter((name) => BUILDS.test(name)));

    // The loop also reaches the scripts that it adds.
    for (const name of names) for (const script of readBuild(scripts[name] ?? "").scripts) for (const other of [script, `pre${script}`, `post${script}`]) if (Object.hasOwn(scripts, other)) names.add(other);

    return [...names].flatMap((name) =>
      [...new Set(readBuild(scripts[name] ?? "").words.map((word) => posix.join(posix.dirname(path), word)))].filter((word) => paths.has(word) && isHidden(word)).map((word) => `wiki.json ignores ${word}, and the script ${name} uses it to make what users get. Take it out of ignore, or name the other files there.`),
    );
  });
};

/** Lists the mistakes that nobody can accept. */
export const listProblems = (loaded: Loaded) => {
  const { project, api, ties } = loaded;

  return [...listUnread(loaded), ...listHiddenBuilds(project), ...updatePages(project, api).problems, ...ties.problems, ...checkLinks(project), ...checkVersions(project), ...checkFiles(project)];
};

/** Lists the sections and files that someone must read. */
export const listPending = ({ project, code, ties }: Loaded) => listChanges(readLock(project.root), createEntries(project, code, ties), ties.symbols);
