import { join, posix } from "node:path";
import type { Tokens } from "marked";

import { type Api, type Entry, type Member, createFence, showCode } from "./api.js";
import { type ApiBlock, GENERATED, type Page } from "./pages.js";
import { type Project, matchPath, readText } from "./project.js";

type Column = "name" | "type" | "default" | "free";
type Update = { readonly raw: string; readonly problems: readonly string[] };

const FOREIGN_PAGES = /\.(?:markdown|mdown|mkdn?|mdx|asciidoc|adoc|textile|rst|org|creole|mediawiki|wiki|pod|rdoc)$/i;

const readColumn = (title: string, index: number): Column => {
  if (index === 0) return "name";
  if (/^type$/i.test(title)) return "type";

  return /^(?:default|value)$/i.test(title) ? "default" : "free";
};

/** The titles that say which kind of member the rows have. */
const KIND_TITLES: ReadonlyMap<string, Member["kind"]> = new Map([["property", "property"], ["method", "method"], ["function", "method"], ["signal", "signal"], ["event", "signal"], ["enum", "enum"]]);

/** A cell of a table has one line, and a bar would end it. The reader of a page takes the signs away again. */
const escapeCell = (text: string) => text.replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ");

const createRow = (cells: readonly string[]) => `|${cells.map((cell) => (cell === "" ? " " : ` ${cell} `)).join("|")}|`;

/** The name in the first cell of a row, such as `send` for `` `send(x, y)` ``. */
const readRowName = (cell: string) => /^`*\s*([\w$.-]+)/.exec(cell)?.[1] ?? cell;

/** The member of each row. Two constructors have the same name, so a row with the whole text of one takes it first. */
const matchRows = ({ members }: Entry, token: Tokens.Table | null): ReadonlyMap<Tokens.TableCell[], Member> => {
  const rows = token?.rows ?? [];
  const found = new Map<Tokens.TableCell[], Member>();
  const taken = new Set<Member>();

  const match = (fits: (member: Member, cell: string) => boolean) => {
    for (const row of rows) {
      const member = found.has(row) ? undefined : members.find((other) => !taken.has(other) && fits(other, row[0]?.text ?? ""));

      if (!member) continue;
      found.set(row, member);
      taken.add(member);
    }
  };

  match(({ label }, cell) => cell === showCode(label));
  match(({ name }, cell) => name === readRowName(cell));

  return found;
};

const createCell = (member: Member, column: Column, old: string) => (column === "name" ? escapeCell(showCode(member.label)) : column === "type" ? escapeCell(member.type) : column === "default" ? escapeCell(member.default) : old);

/** Writes the table again with the names, types and defaults of the code. The other columns stay. */
const updateTable = (entry: Entry, token: Tokens.Table | null, missing: readonly Member[], isInherited: (name: string) => boolean): Update => {
  const problems: string[] = [];
  const matches = matchRows(entry, token);
  const listed = [...matches.values(), ...missing];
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
  const kind = KIND_TITLES.get(title.toLowerCase().replace(/s$/, ""));
  const other = kind && listed.find((member) => member.kind !== undefined && member.kind !== kind);

  if (other) {
    problems.push(`has the title ${title}, and ${other.name} is a ${other.kind}`);
    titles[0] = "Name";
  }

  const rows = (token?.rows ?? []).flatMap((row) => {
    const texts = row.map(({ text }) => escapeCell(text));
    const first = row[0]?.text ?? "";
    const member = matches.get(row);
    let old = 0;

    if (!member) {
      const name = readRowName(first);
      const kept = columns.map((_, index) => (titles[index] === token?.header[old]?.text || index === 0 ? (texts[old++] ?? "") : ""));

      if (isInherited(name)) return [kept];
      problems.push(entry.members.some((other) => other.name === name || first === showCode(other.label)) ? `has ${first} more often than the code` : `has ${first}, and the code does not`);

      // Only a person can say whether these words belong to another name now.
      return kept.some((cell, index) => columns[index] === "free" && cell !== "") ? [kept] : [];
    }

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
    problems.push(`has no ${member.name === "constructor" ? member.label : member.name}`);
    rows.push(columns.map((column) => createCell(member, column, "")));
  }

  return { raw: [createRow(titles.map(escapeCell)), createRow(titles.map(() => "---")), ...rows.map(createRow)].join("\n"), problems };
};

const updateCode = (language: string, code: string): string => {
  const fence = createFence(code, 3);

  return `${fence}${language} ${GENERATED}\n${code}\n${fence}`;
};

const listApiBlocks = (pages: readonly Page[]) => pages.flatMap((page) => page.sections.flatMap((section) => section.blocks.map((block) => ({ page, section, block }))));

/** Compares each `api` block with the code. Returns the mistakes, and the pages without them. */
export const updatePages = ({ config, pages }: Project, { entries, commands }: Api) => {
  const internal = new Set(config.internal);
  const external = new Set(Object.values(config.external ?? {}).flat());
  const blocks = listApiBlocks(pages);
  const problems: string[] = [];
  const texts = new Map(pages.map((page) => [page.name, [...page.parts]]));

  const replace = (page: Page, block: ApiBlock, raw: string) => {
    // A person wrote the table behind a marker that needs a block of code, so the code goes between them.
    const isOwn = block.token !== null && !(block.token.type === "table" && raw.startsWith("```"));
    const part = isOwn ? block.part : block.marker;
    const parts = texts.get(page.name) ?? [];
    const old = parts[part] ?? "";

    const hasGap = part === parts.length - 1 || parts[part + 1]?.startsWith("\n");

    parts[part] = isOwn ? `${raw}${/\n*$/.exec(old)?.[0] ?? ""}` : `${old.trimEnd()}\n${raw}\n${hasGap ? "" : "\n"}`;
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
    const shown = new Set(tables.flatMap((table) => [...matchRows({ ...entry, members }, table).values()]));
    const missing = members.filter((member) => !shown.has(member));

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

/** What makes another version of `1.2.0`, such as in `1.2.0-rc.1`. In `1.2.0-linux.zip`, it is the same version. */
const GOES_ON = /^(?:\w|\+|\.\d|-(?:\d|(?:alpha|beta|canary|dev|next|nightly|pre|preview|rc|snapshot)(?![a-z])))/i;
const ARCHIVE = /(?:\.(?:tgz|zip|whl|exe|dmg|msi|deb|rpm|apk|tar(?:\.\w+)?))?[.+-]*$/i;

/** A page can name the file of a release, and each release gives it another name. */
export const checkVersions = ({ repository, pages, files }: Project): readonly string[] => {
  const text = files.find(({ path }) => path === "package.json")?.text;
  const { version } = text ? (JSON.parse(text) as { version?: string }) : {};
  const name = repository.split("/")[1] ?? "";

  if (!version) return [];

  return pages.flatMap(({ sections }) =>
    sections.flatMap(({ key, text: own }) =>
      [...own.matchAll(new RegExp(`${escape(name)}[-@]v?(\\d+\\.\\d+\\.\\d+[\\w.+-]*)`, "g"))].filter(([, found = ""]) => !found.startsWith(version) || GOES_ON.test(found.slice(version.length))).map(([found]) => `${key}: ${found.replace(ARCHIVE, "")} is wrong, the version is ${version}`),
    ),
  );
};

/** Files that GitHub or a tool for writing code reads under these names. */
const OTHER_DOCUMENTS = /^\.github\/|(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|SUPPORT|GOVERNANCE|LICENSE|NOTICE|AGENTS|CLAUDE)\.\w+$/i;

/** A page outside the folder of the pages has nobody who compares it with the code. */
export const checkFiles = ({ files, config }: Project): readonly string[] =>
  files.map(({ path }) => path).filter((path) => (/\.md$/i.test(path) || FOREIGN_PAGES.test(path)) && !OTHER_DOCUMENTS.test(path) && !config.ignore?.some((pattern) => matchPath(path, pattern))).map((path) => `${path} belongs in the wiki, because nothing compares it with the code here`);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const decodeLink = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const getWikiAddress = (repository: string) => `https://github.com/${repository}/wiki`;

/** GitHub reads the same address in several forms. */
const normalizeAddress = (repository: string, link: string) =>
  link
    .replace(/^(?:https?:)?\/\/(?:www\.)?(github\.com|raw\.githubusercontent\.com)(?=\/)/i, (_, host: string) => `https://${host.toLowerCase()}`)
    .replace(new RegExp(`^(https://[a-z.]+/(?:wiki/)?)${escape(repository)}(?=[/?#]|$)`, "i"), (_, start: string) => `${start}${repository}`);

/** The path in the wiki and the anchor of a link, or `null` for a link to another place. */
const readWikiLink = (repository: string, address: string) => {
  const link = normalizeAddress(repository, address);
  const wiki = getWikiAddress(repository);
  const raw = `https://raw.githubusercontent.com/wiki/${repository}`;
  const base = [wiki, raw].find((start) => link === start || /^[/#?]/.test(link.startsWith(start) ? link.slice(start.length) : ""));

  // `…/wikis` looks like the wiki, and GitHub has nothing there.
  if (base === undefined && link.startsWith(wiki)) return { isFull: true, path: link.slice(wiki.lastIndexOf("/")), anchor: undefined };

  if (base === undefined && /^(?:[a-z][a-z+.-]*:|\/\/)/i.test(link)) return null;

  const [, path = "", anchor] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/s.exec(base === undefined ? link : link.slice(base.length).replace(/^\//, "")) ?? [];

  return { isFull: base !== undefined, path: path === "" ? "" : posix.normalize(decodeLink(path)).replace(/^\.\//, ""), anchor };
};

/** The file of the wiki that a link shows, such as a picture. The link can also go to the same file in the repository. */
export const findWikiFile = (project: Project, link: string, isReadme: boolean) => {
  const { repository, wikiFiles, wikiStart } = project;
  const file = readRepositoryLink(project, link, isReadme);

  if (file) return wikiFiles.find((path) => `${wikiStart}${path}` === file.path);

  const path = readWikiLink(repository, link)?.path;

  return wikiFiles.find((other) => other === path);
};

/** The path in the repository and the anchor of a link to GitHub. */
const readFileLink = (repository: string, link: string) => {
  const name = escape(repository);
  // The first page of the repository shows README.md, and `#readme` is GitHub's own address of it.
  const [, section] = new RegExp(`^https://github\\.com/${name}(?:/tree/(?:main|HEAD))?/?(?:\\?tab=readme-ov-file)?#(?!readme$)(.+)`).exec(normalizeAddress(repository, link)) ?? [];

  if (section !== undefined) return { path: "README.md", anchor: section };

  const [, path, anchor] = new RegExp(`^https://(?:github\\.com/${name}/(?:blob|tree|raw|blame|edit)|raw\\.githubusercontent\\.com/${name}(?:/refs/heads)?)/(?:main|HEAD)/([^#?]+)(?:\\?[^#]*)?(?:#(.*))?`).exec(normalizeAddress(repository, link)) ?? [];

  return path === undefined ? null : { path, anchor };
};

const cleanPath = (path: string) => posix.normalize(decodeLink(path)).replace(/^\.\//, "").replace(/\/$/, "");

const LINES = /^L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/;

const readLines = (anchor = ""): readonly [number, number] | undefined => {
  const [, from, to = from] = LINES.exec(anchor) ?? [];

  return from === undefined ? undefined : [Math.min(Number(from), Number(to)), Math.max(Number(from), Number(to))];
};

/** The file or folder of the repository that a link shows, and its lines. Only README.md can name a file without the whole address. */
export const readRepositoryLink = ({ repository }: Project, link: string, isReadme: boolean) => {
  const wiki = readWikiLink(repository, link);
  const found = readFileLink(repository, link) ?? (isReadme && wiki && !wiki.isFull && wiki.path !== "" ? wiki : null);

  return found && { path: cleanPath(found.path), lines: readLines(found.anchor) };
};

/** An address of another website can only be tried, and that is no work for this check. */
export const isOwnLink = ({ repository }: Project, link: string) => (readFileLink(repository, link) ?? readWikiLink(repository, link)) !== null;

export const checkLinks = ({ root, wikiFolder, wikiStart, repository, pages, wikiFiles, paths, files }: Project): readonly string[] => {
  const folders = new Set([...paths].flatMap((path) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"))));

  const findAnchorProblem = (page: Page, anchor: string | undefined) => (anchor === undefined || anchor === "" || page.anchors.has(decodeLink(anchor)) ? null : "no such section");

  const findFileProblem = (link: string, anchor: string | undefined) => {
    const path = cleanPath(link);
    const file = path.startsWith(wikiStart) ? join(wikiFolder, path.slice(wikiStart.length)) : join(root, path);
    const target = pages.find((page) => page.file === file);

    if (path !== "." && !paths.has(path) && !folders.has(path)) return "no such file in the repository";

    const lines = readLines(anchor);

    if (lines) {
      const length = paths.has(path) ? (files.find((other) => other.path === path)?.text ?? readText(file)).trimEnd().split("\n").length : 0;

      return lines[0] < 1 || lines[1] > length ? `the file ends at line ${length}` : null;
    }
    if (!anchor) return null;
    if (target) return findAnchorProblem(target, anchor);

    return /\.(?:md|markdown)$/i.test(path) ? null : "a file has only lines, such as #L12";
  };

  const findProblem = (page: Page, link: string) => {
    const file = readFileLink(repository, link);

    if (file) return findFileProblem(file.path, file.anchor);

    const target = readWikiLink(repository, link);

    if (!target) return null;

    const { isFull, path, anchor } = target;

    if (path === "" && !isFull) return findAnchorProblem(page, anchor);
    if (page.name === "README" && !isFull) return findFileProblem(path, anchor);

    const other = pages.find(({ name }) => name !== "README" && name === (path || "Home"));

    if (other) return findAnchorProblem(other, anchor);

    return wikiFiles.includes(path) ? null : "no such page";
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
