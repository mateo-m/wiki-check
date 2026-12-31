import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import type { Tokens } from "marked";

import { type Api, type Entry, type Member } from "./api.js";
import { type ApiBlock, GENERATED, type Page } from "./pages.js";
import { type Project, matchPath } from "./project.js";

type Column = "name" | "type" | "default" | "free";
type Update = { readonly raw: string; readonly problems: readonly string[] };

const FENCE = "```";
const FOREIGN_PAGES = /\.(?:markdown|mdown|mkdn?|mdx|asciidoc|adoc|textile|rst|org|creole|mediawiki|wiki|pod|rdoc)$/i;

const readColumn = (title: string, index: number): Column => {
  if (index === 0) return "name";
  if (/^type$/i.test(title)) return "type";

  return /^(?:default|value)$/i.test(title) ? "default" : "free";
};

/** The titles that say which kind of member the rows have. */
const KIND_TITLES: Readonly<Record<string, Member["kind"]>> = { property: "property", method: "method", function: "method", signal: "signal", event: "signal", enum: "enum" };

const createRow = (cells: readonly string[]) => `|${cells.map((cell) => (cell === "" ? " " : ` ${cell} `)).join("|")}|`;

/** The name in the first cell of a row, such as `send` for `` `send(x, y)` ``. */
const readRowName = (cell: string) => /^`?([\w$.-]+)/.exec(cell)?.[1] ?? cell;

const findMember = ({ members }: Entry, cell: string): Member | undefined => members.find(({ label }) => cell === `\`${label}\``) ?? members.find(({ name }) => name === readRowName(cell));

const createCell = (member: Member, column: Column, old: string) => (column === "name" ? `\`${member.label}\`` : column === "type" ? member.type : column === "default" ? member.default : old);

/** Writes the table again with the names, types and defaults of the code. The other columns stay. */
const updateTable = (entry: Entry, token: Tokens.Table | null, missing: readonly Member[], isInherited: (name: string) => boolean): Update => {
  const problems: string[] = [];
  const shown = token ? token.rows.flatMap(([cell]) => findMember(entry, cell?.text ?? "") ?? []) : [];
  const listed = [...shown, ...missing];
  const titles = token?.header.map(({ text }) => text) ?? ["Name", ...(listed.some(({ type }) => type) ? ["Type"] : []), ...(listed.some((member) => member.default) ? ["Default"] : []), "Description"];
  const columns = titles.map(readColumn);

  for (const [column, title] of [["type", "Type"], ["default", "Default"]] as const) {
    if (!columns.includes(column) && listed.some((member) => member[column])) {
      problems.push(`has no column ${title}`);
      columns.splice(column === "default" && columns.includes("type") ? 2 : 1, 0, column);
      titles.splice(column === "default" && columns.includes("type") ? 2 : 1, 0, title);
    }
  }

  if (listed.length > 0 && !columns.includes("free")) {
    problems.push("has no column that says what each part is");
    columns.push("free");
    titles.push("Description");
  }

  const [title = ""] = titles;
  const kind = KIND_TITLES[title.toLowerCase().replace(/s$/, "")];
  const other = kind && listed.find((member) => member.kind !== undefined && member.kind !== kind);

  if (other) {
    problems.push(`has the title ${title}, and ${other.name} is a ${other.kind}`);
    titles[0] = "Name";
  }

  const rows = (token?.rows ?? []).flatMap((row) => {
    const texts = row.map(({ text }) => text.replaceAll("|", "\\|"));
    const first = row[0]?.text ?? "";
    const member = findMember(entry, first);

    if (!member) {
      if (isInherited(readRowName(first))) return [texts];
      problems.push(`has ${first}, and the code does not`);

      return [];
    }

    let old = 0;

    return [
      columns.map((column, index) => {
        const isNew = index > 0 && titles[index] !== token?.header[old]?.text;
        const before = isNew ? "" : (texts[old++] ?? "");
        const cell = createCell(member, column, before);

        if (cell !== before && !isNew) problems.push(`has ${before || "nothing"} as the ${column} of ${member.name}, and the code has ${cell || "nothing"}`);
        if (column === "free" && index === columns.indexOf("free") && before === "") problems.push(`does not say what ${member.name} is`);

        return cell;
      }),
    ];
  });

  for (const member of missing) {
    problems.push(`has no ${member.name}`);
    rows.push(columns.map((column) => createCell(member, column, "")));
  }

  return { raw: [createRow(titles), createRow(titles.map(() => "---")), ...rows.map(createRow)].join("\n"), problems };
};

const updateCode = (language: string, code: string): string => `${FENCE}${language} ${GENERATED}\n${code}\n${FENCE}`;

const listApiBlocks = (pages: readonly Page[]) => pages.flatMap((page) => page.sections.flatMap((section) => section.blocks.map((block) => ({ page, section, block }))));

/** Compares each `api` block with the code. Returns the mistakes, and the pages without them. */
export const updatePages = ({ config, pages }: Project, { entries, commands }: Api) => {
  const internal = new Set(config.internal);
  const external = new Set(Object.values(config.external ?? {}).flat());
  const blocks = listApiBlocks(pages);
  const problems: string[] = [];
  const texts = new Map(pages.map((page) => [page.name, [...page.parts]]));

  const replace = (page: Page, { part, token }: ApiBlock, raw: string) => {
    const parts = texts.get(page.name) ?? [];
    const old = parts[part] ?? "";

    const hasGap = part === parts.length - 1 || parts[part + 1]?.startsWith("\n");

    parts[part] = token ? `${raw}${/\n*$/.exec(old)?.[0] ?? ""}` : `${old.trimEnd()}\n${raw}\n${hasGap ? "" : "\n"}`;
  };

  const names = new Set(entries.flatMap(({ name, members }) => [name, ...members.map((member) => `${name}.${member.name}`)]));

  for (const name of internal) if (!names.has(name)) problems.push(`wiki.json lists ${name} in internal, and the API has no such name`);

  for (const { name, usage } of commands) {
    const own = blocks.filter(({ block }) => block.name === name);

    if (own.length === 0) problems.push(`No page has <!-- api: ${name} --> for the command`);
    for (const { page, section, block } of own) {
      const code = updateCode("text", usage);

      if (block.token?.type !== "code" || block.token.raw.trim() !== code) problems.push(`${section.key}: the usage text of ${name} is not the one that the command prints`);
      replace(page, block, code);
    }
  }

  for (const entry of entries) {
    if (internal.has(entry.name)) continue;

    const own = blocks.filter(({ block }) => block.name === entry.name);
    const members = entry.members.filter(({ name }) => !internal.has(`${entry.name}.${name}`));

    if (own.length === 0) {
      problems.push(`No page has <!-- api: ${entry.name} -->, and users can use it (${entry.file})`);
      continue;
    }

    if (entry.signature !== null) {
      for (const { page, section, block } of own) {
        const code = updateCode("ts", entry.signature);

        if (block.token?.type !== "code" || block.token.raw.trim() !== code) problems.push(`${section.key}: the block of ${entry.name} is not the one of the code`);
        replace(page, block, code);
      }
      continue;
    }

    // The type changes only what the type that it extends has. The marker then stands alone.
    if (members.length === 0 && own.every(({ block }) => block.token === null)) continue;

    const tables = own.map(({ block }) => (block.token?.type === "table" ? block.token : null));
    const shown = new Set(tables.flatMap((table) => table?.rows.flatMap(([cell]) => findMember(entry, cell?.text ?? "")?.name ?? []) ?? []));
    const missing = members.filter(({ name }) => !shown.has(name));

    for (const [index, { page, section, block }] of own.entries()) {
      const { raw, problems: found } = updateTable({ ...entry, members }, tables[index] ?? null, index === own.length - 1 ? missing : [], (name) => external.has(`${entry.name}.${name}`));

      problems.push(...found.map((problem) => `${section.key}: the table of ${entry.name} ${problem}`));
      if (found.length === 0 && tables[index]?.raw.trim() !== raw) problems.push(`${section.key}: the table of ${entry.name} is not written as the code gives it`);
      replace(page, block, raw);
    }
  }

  for (const { section, block } of blocks) {
    if (![...entries, ...commands].some(({ name }) => name === block.name) || internal.has(block.name)) problems.push(`${section.key}: <!-- api: ${block.name} --> names nothing that users can use`);
  }

  return { problems, texts: new Map([...texts].map(([name, parts]) => [name, parts.join("")])) };
};

/** A page can name the file of a release, and each release gives it another name. */
export const checkVersions = ({ repository, pages, files }: Project): readonly string[] => {
  const text = files.find(({ path }) => path === "package.json")?.text;
  const { version } = text ? (JSON.parse(text) as { version?: string }) : {};
  const name = repository.split("/")[1] ?? "";

  if (!version) return [];

  return pages.flatMap(({ sections }) =>
    sections.flatMap(({ key, text: own }) =>
      [...own.matchAll(new RegExp(`${escape(name)}[-@]v?(\\d+\\.\\d+\\.\\d+)`, "g"))].filter(([, found]) => found !== version).map(([found]) => `${key}: ${found} is wrong, the version is ${version}`),
    ),
  );
};

/** Files that GitHub or a tool for writing code reads under these names. */
const OTHER_DOCUMENTS = /^\.github\/|(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|SUPPORT|GOVERNANCE|LICENSE|NOTICE|AGENTS|CLAUDE)\.\w+$/i;

/** A page outside the wiki has nobody who compares it with the code. */
export const checkFiles = ({ paths, config }: Project): readonly string[] =>
  [...paths].filter((path) => (/\.md$/i.test(path) || FOREIGN_PAGES.test(path)) && !OTHER_DOCUMENTS.test(path) && !config.ignore?.some((pattern) => matchPath(path, pattern))).map((path) => `${path} belongs in the wiki, because nothing compares it with the code here`);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const decodeLink = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

export const checkLinks = ({ root, wikiFolder, repository, pages, wikiFiles, paths }: Project): readonly string[] => {
  const wiki = `https://github.com/${repository}/wiki`;
  const blob = new RegExp(`^https://(?:github\\.com/${escape(repository)}/(?:blob|tree|raw)|raw\\.githubusercontent\\.com/${escape(repository)}(?:/refs/heads)?)/main/([^#?]+)(?:\\?[^#]*)?(?:#(.*))?`);
  const folders = new Set([...paths].flatMap((path) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"))));

  const findAnchorProblem = (page: Page, anchor: string | undefined) => (anchor === undefined || page.anchors.has(decodeLink(anchor)) ? null : "no such section");

  const findFileProblem = (link: string, anchor: string | undefined) => {
    const path = posix.normalize(decodeLink(link)).replace(/\/$/, "");
    const readme = pages.find(({ name }) => name === "README");

    if (path !== "." && !paths.has(path) && !folders.has(path)) return "no such file in the repository";

    return path === "README.md" && readme ? findAnchorProblem(readme, anchor) : null;
  };

  const findProblem = (page: Page, link: string) => {
    const [, file, line] = blob.exec(link) ?? [];

    if (file) return findFileProblem(file, line);

    const isWikiLink = link === wiki || link.startsWith(`${wiki}/`) || link.startsWith(`${wiki}#`);

    if ((/^[a-z][a-z+.-]*:/i.test(link) || link.startsWith("//")) && !isWikiLink) return null;

    const [path = "", anchor] = (isWikiLink ? link.slice(wiki.length).replace(/^\//, "") || "Home" : link).split("#");

    if (path === "") return findAnchorProblem(page, anchor);
    if (page.name === "README" && !isWikiLink) return existsSync(join(root, decodeLink(path))) ? findFileProblem(path, anchor) : "no such file in the repository";

    const name = posix.normalize(decodeLink(path));
    const target = pages.find((other) => other.name !== "README" && other.name === name);

    if (target) return findAnchorProblem(target, anchor);

    return !/\.md$/i.test(name) && existsSync(join(wikiFolder, name)) ? null : "no such page";
  };

  return [
    ...pages.flatMap((page) =>
      page.sections.flatMap(({ key, links }) =>
        links.flatMap((link) => {
          const problem = findProblem(page, link);

          return problem ? [`${key}: the link ${link} is wrong, ${problem}`] : [];
        }),
      ),
    ),
    ...wikiFiles.filter((path) => FOREIGN_PAGES.test(path)).map((path) => `The wiki has ${path}. Only pages that end in .md can be checked.`),
  ];
};
