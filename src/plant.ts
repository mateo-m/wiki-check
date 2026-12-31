import { checkFacts, checkLinks, checkNames, compareSurface } from "./compare.js";
import { type Project, isLayout } from "./config.js";
import { checkExamples } from "./examples.js";
import { type Example, type Page, readPage } from "./markdown.js";
import type { Entry, Member } from "./surface.js";

export type Result = { readonly planted: number; readonly missed: readonly string[] };

const MARK = "Wrong";

/** The ways in which the code can change and leave a table wrong. */
const changeMember = (member: Member): readonly (readonly [string, Member])[] => [
  ["name", { ...member, name: member.name + MARK }],
  ...(member.type && member.type !== "alias" ? [["type", { ...member, type: member.type + MARK }] as const] : []),
  ...(member.default === undefined ? [] : [["default", { ...member, default: member.default + MARK }] as const]),
  ...(member.isReadOnly === undefined ? [] : [["read-only state", { ...member, isReadOnly: !member.isReadOnly }] as const]),
  ...(member.isOptional === undefined ? [] : [["optional state", { ...member, isOptional: !member.isOptional }] as const]),
];

/** Changes each public name, type and default of the code, one at a time, and lists the changes that no page shows. */
const plantInCode = ({ pages, config }: Project, entries: readonly Entry[]): Result => {
  const { internal = [] } = config;
  let planted = 0;
  const missed: string[] = [];

  for (const entry of entries) {
    for (const member of internal.includes(entry.name) ? [] : entry.members) {
      if (internal.includes(`${entry.name}.${member.name}`)) continue;

      for (const [part, changed] of changeMember(member)) {
        const changedEntry = { ...entry, members: entry.members.map((other) => (other === member ? changed : other)) };

        planted++;
        if (compareSurface(pages, [changedEntry], config).length === 0) missed.push(`the ${part} of ${entry.name}.${member.name} (${entry.source})`);
      }
    }
  }

  return { planted, missed };
};

type Plant = { readonly page: Page; readonly line: number; readonly find: string; readonly copy: Page };

const spoilLine = (page: Page, line: number, find: string, replace: string): readonly Plant[] => {
  const lines = page.text.split("\n");
  const original = lines[line - 1] ?? "";

  if (!original.includes(find)) return [];
  lines[line - 1] = original.replace(find, () => replace);

  return [{ page, line, find, copy: readPage(page.name, lines.join("\n")) }];
};

const listPlants = (page: Page, { config, repository }: Project) => [
  ...page.names
    .filter(({ name }) => !(config.external ?? []).some((other) => other === name || other === `${page.name}/*`))
    .flatMap(({ code, name, line }) => spoilLine(page, line, `\`${code}\``, `\`${code.replace(name, name + MARK)}\``)),
  ...page.text.split("\n").flatMap((text, index) =>
    [...text.matchAll(/\]\(([^)\s]+)\)/g)]
      .map(([, link = ""]) => link)
      .filter((link) => page.links.includes(link) && (!/^[a-z]+:/i.test(link) || link.startsWith(`https://github.com/${repository}/wiki`)))
      .flatMap((link) => spoilLine(page, index + 1, `](${link})`, `](${link}-${MARK})`)),
  ),
  ...(config.facts ?? [])
    .filter((fact) => fact.page === page.name)
    .flatMap(({ says }) => spoilLine(page, page.text.split("\n").findIndex((text) => text.includes(says)) + 1, says, MARK)),
];

/** Makes a mistake in each name, link and fact of the pages, one at a time, and lists the ones that the checks do not see. */
const plantInPages = (project: Project): Result => {
  const plants = project.pages.filter(({ name }) => !isLayout(name)).flatMap((page) => listPlants(page, project));

  const isNoticed = ({ page, copy }: Plant) => {
    const changed = { ...project, pages: project.pages.map((other) => (other === page ? copy : other)) };

    return [checkNames, checkLinks, checkFacts].some((check) => check(changed).length > 0);
  };

  return { planted: plants.length, missed: plants.filter((plant) => !isNoticed(plant)).map(({ page, line, find }) => `${page.name}, line ${line}: ${find}`) };
};

/** Gives the first public name in an example another spelling. An example without one says nothing about the code. */
const spoilExample = (example: Example, names: readonly string[]): readonly Example[] => {
  if (example.language === "json") return [{ ...example, code: example.code + MARK }];
  if (names.length === 0 || !["qml", "ts"].includes(example.language)) return [];

  const code = example.code.replace(new RegExp(`(?<![\\w"'.])(?:${names.join("|")})(?=\\s*[({])`), (name) => name + MARK);

  return code === example.code ? [] : [{ ...example, code }];
};

const plantInExamples = async (project: Project, entries: readonly Entry[]): Promise<Result> => {
  const names = entries.filter(({ title }) => title !== null && /^\w+$/.test(title)).map(({ name }) => name);
  const pages = project.pages.map((page) => ({ ...page, examples: page.examples.flatMap((example) => spoilExample(example, names)) }));
  const places = pages.flatMap((page) => page.examples.map(({ line }) => `${page.name}, example at line ${line}`));
  const problems = await checkExamples({ ...project, pages });

  return { planted: places.length, missed: places.filter((place) => !problems.some((problem) => problem.startsWith(`${place}:`))) };
};

/**
 * An eval of the checks, without a model. It makes mistakes on purpose, and each one must be reported.
 * What the checks miss is a part of the pages that can go out of date without notice.
 */
export const evaluateChecks = async (project: Project, entries: readonly Entry[]) => ({
  "Changes of the code": plantInCode(project, entries),
  "Mistakes in names, links and facts": plantInPages(project),
  "Mistakes in examples": await plantInExamples(project, entries),
});
