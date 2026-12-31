import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { type Config, type Project, hashPage, isLayout, matchFiles, readLock, runGit } from "./config.js";
import { type Page, type Row, type Section, listCode } from "./markdown.js";
import { type Entry, type Member, readSurface } from "./surface.js";

const MEMBER_COLUMNS = ["property", "field", "option", "method", "member", "signal", "name"];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hasName = (code: string, name: string) => new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(code);

const isTitleOf = (entry: Entry, title: string) =>
  entry.title !== null && (title === entry.title || new RegExp(`^${escape(entry.title)}(?=\\(|$)`).test(title));

/** The entry of the innermost section with a title that names one. */
const findOwner = (section: Section, entries: readonly Entry[]) => {
  for (const title of section.path.toReversed()) {
    const owner = entries.find((entry) => isTitleOf(entry, title));

    if (owner) return owner;
  }

  return null;
};

const normalizeType = (type: string) =>
  type.replace(/\breadonly /g, "").replace(/^Readonly<(.*)>$/, "$1").replace(/\s*\|\s*undefined/g, "").replace(/[\s;\\]/g, "");

const compareRow = (row: Row, member: Member, section: Section) => {
  const problems: string[] = [];
  const type = listCode(row.cells.type ?? "").join("");
  const [value] = listCode(row.cells.default ?? "");
  const saysReadOnly = /read-only/i.test(row.text) || /\bread\b/i.test(section.title);
  // A field with a default is optional.
  const saysOptional = /\boptional\b/i.test(row.cells.type ?? "") || value !== undefined;

  if (type && member.type && member.type !== "alias" && normalizeType(type) !== normalizeType(member.type)) {
    problems.push(`has the type ${type}, and the code has ${member.type}`);
  }

  if (value && member.default !== undefined && value !== member.default) {
    problems.push(`has the default ${value}, and the code has ${member.default}`);
  }

  if (row.cells.type !== undefined && member.isReadOnly !== undefined && saysReadOnly !== member.isReadOnly) {
    problems.push(member.isReadOnly ? "is read-only in the code" : "is not read-only in the code");
  }

  if (row.cells.type !== undefined && member.isOptional !== undefined && saysOptional !== member.isOptional) {
    problems.push(member.isOptional ? "is optional in the code" : "is required in the code");
  }

  return problems;
};

/** Finds what the code has and the pages do not, and the reverse. */
export const compareSurface = (pages: readonly Page[], entries: readonly Entry[], { internal = [], inherited = [] }: Pick<Config, "internal" | "inherited"> = {}) => {
  const problems: string[] = [];
  const sections = pages.flatMap((page) => page.sections.map((section) => ({ page, section, owner: findOwner(section, entries) })));
  const allCode = pages.flatMap((page) => [...listCode(page.sections.map((section) => section.text).join("\n")), ...page.examples.map(({ code }) => code)]);
  const unusedInternal = new Set(internal);

  for (const entry of entries) {
    if (unusedInternal.delete(entry.name)) continue;

    const own = sections.filter(({ owner }) => owner === entry);

    if (entry.title === null) {
      if (!allCode.some((code) => hasName(code, entry.name))) problems.push(`No page mentions ${entry.name} (${entry.source})`);
      continue;
    }

    if (own.length === 0) {
      problems.push(`No page has a section with the title ${entry.title} (${entry.source})`);
      continue;
    }

    for (const member of entry.members) {
      if (unusedInternal.delete(`${entry.name}.${member.name}`)) continue;

      const isDocumented = own.some(
        ({ section }) =>
          listCode(section.text).some((code) => hasName(code, member.name)) ||
          (member.kind === "option" && hasName(section.code, member.name)),
      );

      if (!isDocumented) problems.push(`The section ${entry.title} does not describe ${member.name} (${entry.source})`);
    }

    for (const { page, section } of own) {
      for (const row of section.rows) {
        if (!MEMBER_COLUMNS.includes(Object.keys(row.cells)[0] ?? "")) continue;

        for (const code of row.names) {
          const [name = ""] = /^-{0,2}[\w-]+/.exec(code) ?? [];
          const member = entry.members.find((candidate) => candidate.name === name);
          const place = `${page.name}, section ${section.title}: ${code}`;

          if (!member && inherited.includes(`${entry.name}.${name}`)) continue;
          if (!member) problems.push(`${place} does not exist in ${entry.source}`);
          else problems.push(...compareRow(row, member, section).map((problem) => `${place} ${problem}`));
        }
      }
    }
  }

  problems.push(...[...unusedInternal].map((name) => `wiki.json hides ${name}, which does not exist`));

  return problems;
};

/** Finds options in the examples that the command does not have. */
export const checkCommands = (pages: readonly Page[], entries: readonly Entry[], packageName: string) => {
  const options = new Set(entries.flatMap(({ members }) => members.filter(({ kind }) => kind === "option").map(({ name }) => name)));

  if (options.size === 0) return [];

  const call = new RegExp(`(?<![\\w./-])${escape(packageName)}(?= )[^\\n|&;]*`, "g");

  return pages.flatMap((page) =>
    [...page.examples.map(({ code }) => code), ...listCode(page.sections.map(({ text }) => text).join("\n"))].flatMap((code) =>
      (code.replace(/\s*\\?\n\s*(?=-)/g, " ").match(call) ?? []).flatMap((command) =>
        (command.match(/(?<= )--[a-z][\w-]*/g) ?? [])
          .filter((option) => !options.has(option))
          .map((option) => `${page.name}: the command has no option ${option}`),
      ),
    ),
  );
};

export const checkLinks = ({ root, wikiFolder, repository, pages }: Pick<Project, "root" | "wikiFolder" | "repository" | "pages">) => {
  const wiki = `https://github.com/${repository}/wiki`;
  const blob = new RegExp(`^https://github\\.com/${escape(repository)}/(?:blob|tree)/main/([^#]+)`);

  const findProblem = (page: Page, link: string) => {
    const file = blob.exec(link)?.[1];

    if (file) return existsSync(join(root, file)) ? null : "no such file in the repository";

    const isWikiLink = link.startsWith(wiki);

    if (/^[a-z]+:/i.test(link) && !isWikiLink) return null;

    const [path = "", anchor] = (isWikiLink ? link.slice(wiki.length).replace(/^\//, "") || "Home" : link).split("#");
    const isReadme = page.name === "README" && !isWikiLink;
    const target = path === "" ? page : isReadme ? undefined : pages.find(({ name }) => name === decodeURIComponent(path));

    if (!target) {
      return existsSync(join(isReadme ? root : wikiFolder, path)) && !path.endsWith(".md") ? null : "no such page";
    }

    return anchor === undefined || target.anchors.has(anchor) ? null : "no such section";
  };

  return pages.flatMap((page) =>
    page.links.flatMap((link) => {
      const problem = findProblem(page, link);

      return problem ? [`${page.name}: the link ${link} is wrong, ${problem}`] : [];
    }),
  );
};

/** The files that can prove a name. The documentation and the packages of other people cannot. */
const readCode = ({ root, files }: Pick<Project, "root" | "files">) =>
  files
    .filter((file) => !/(?:^|\/)vendor\/|\.(?:md|lock|tgz|png|webp|ttf)$|^wiki(?:\.lock)?\.json$/.test(file))
    .map((file) => `${file}\n${readFileSync(join(root, file), "utf8")}`)
    .join("\n");

const codeOf = new WeakMap<readonly string[], ReadonlySet<string>>();

/** All words of the code. The eval asks for them many times. */
const listWords = (project: Pick<Project, "root" | "files">) => {
  const words = codeOf.get(project.files) ?? new Set(readCode(project).match(/-{0,2}[\w$]+(?:-[\w$]+)*/g)?.flatMap((word) => [word, ...word.split("-")]));

  codeOf.set(project.files, words);

  return words;
};

/** Finds names in the text that the code does not have. */
export const checkNames = (project: Project) => {
  const { external = [], inherited = [] } = project.config;
  const inheritedNames = inherited.map((name) => name.split(".").at(-1));
  const words = listWords(project);
  const pages = project.pages.filter(({ name }) => !isLayout(name));
  const unused = external.filter((other) => !pages.some((page) => other === `${page.name}/*` || page.names.some(({ name }) => name === other)));

  return [
    ...pages
      .filter((page) => !external.includes(`${page.name}/*`))
      .flatMap((page) =>
        page.names
          .filter(({ name }) => !words.has(name) && !external.includes(name) && !inheritedNames.includes(name))
          .map(({ code, line }) => `${page.name}, line ${line}: the code has no ${code}. If it comes from other software, list it in "external" of wiki.json.`),
      ),
    ...unused.map((name) => `wiki.json lists ${name} in "external", and no page has it`),
  ];
};

/** Checks the sentences of `facts`: the page still says them, and the code still makes them true. */
export const checkFacts = ({ root, pages, config }: Project) =>
  (config.facts ?? []).flatMap(({ page, says, file, code }) => {
    const text = pages.find(({ name }) => name === page)?.text ?? "";
    const source = existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : "";

    return [
      ...(text.includes(says) ? [] : [`${page} does not say "${says}" any more. Change the page, or the fact in wiki.json.`]),
      ...(source.includes(code) ? [] : [`${page} says "${says}", and ${file} has no "${code}" any more`]),
    ];
  });

/** Checks that each page has its sources, and that no code is without a page. */
export const checkCoverage = (project: Project) => {
  const { config, pages, files } = project;
  const problems: string[] = [];
  const names = pages.map(({ name }) => name).filter((name) => !isLayout(name));

  for (const name of names) if (!config.pages[name]) problems.push(`wiki.json does not list the page ${name}`);

  for (const [name, patterns] of Object.entries(config.pages)) {
    if (!names.includes(name)) problems.push(`wiki.json lists ${name}, which is not a page`);

    for (const pattern of patterns) {
      if (matchFiles(files, [pattern]).length === 0) problems.push(`${pattern} of the page ${name} matches no file`);
    }
  }

  const described = new Set(matchFiles(files, Object.values(config.pages).flat()));

  for (const file of matchFiles(files, config.code)) {
    if (!described.has(file)) problems.push(`No page in wiki.json describes ${file}`);
  }

  for (const file of files) {
    if (file.endsWith(".md") && file !== "README.md") problems.push(`${file} belongs in the wiki`);
  }

  return problems;
};

/** Checks that the eval passed for these pages, this code and this commit of the wiki. */
export const checkLock = (project: Project) => {
  const { root, wikiFolder, pages } = project;
  const lock = readLock(root);
  const problems = pages
    .filter((page) => !isLayout(page.name) && lock.pages[page.name] !== hashPage(project, page))
    .map(({ name }) => `${name} or its code changed after the last eval. Run wiki-check eval.`);

  if (runGit(wikiFolder, "status", "--porcelain")) problems.push("The wiki has changes without a commit");
  if (runGit(wikiFolder, "rev-parse", "HEAD") !== lock.wiki) problems.push("The wiki is not at the commit of the last eval. Run wiki-check eval.");

  return problems;
};

export const readEntries = ({ root, config }: Project) => readSurface(root, config.surface);

export const compareProject = (project: Project, entries: readonly Entry[]) => [
  ...checkCoverage(project),
  ...checkLinks(project),
  ...checkNames(project),
  ...checkFacts(project),
  ...compareSurface(project.pages, entries, project.config),
  ...checkCommands(project.pages, entries, project.packageName),
];
