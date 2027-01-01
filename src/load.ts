import { type Api, readApi } from "./api.js";
import { checkFiles, checkLinks, checkVersions, updatePages } from "./compare.js";
import { createEntries, listChanges, readLock } from "./lock.js";
import { type Project, matchPath, readProject } from "./project.js";
import { type CodeFile, readCode } from "./symbols.js";
import { type Ties, tieSections } from "./ties.js";

export type Loaded = { readonly project: Project; readonly code: readonly CodeFile[]; readonly api: Api; readonly ties: Ties };

export const load = (root: string, wikiFolder: string): Loaded => {
  const project = readProject(root, wikiFolder);
  const code = readCode(project.files);
  const api = readApi(root, project.files, project.config.api ?? []);

  return { project, code, api, ties: tieSections(project, code, api) };
};

const listUnread = ({ project: { config }, code }: Loaded) =>
  code.flatMap(({ path, problem }) => (problem && !config.ignore?.some((pattern) => matchPath(path, pattern)) ? [`${path}: ${problem}`] : []));

/** Lists the mistakes that nobody can accept. */
export const listProblems = (loaded: Loaded) => {
  const { project, api, ties } = loaded;

  return [...listUnread(loaded), ...updatePages(project, api).problems, ...ties.problems, ...checkLinks(project), ...checkVersions(project), ...checkFiles(project)];
};

/** Lists the sections and files that someone must read. */
export const listPending = ({ project, code, ties }: Loaded) => listChanges(readLock(project.root), createEntries(project, code, ties), ties.symbols);
