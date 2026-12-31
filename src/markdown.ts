export type Row = { readonly names: readonly string[]; readonly cells: Readonly<Record<string, string>>; readonly text: string };

export type Example = {
  readonly language: string;
  readonly code: string;
  /** The file name that the text above the example gives, such as `main.qml`. */
  readonly file: string | null;
  readonly line: number;
};

export type Section = {
  readonly title: string;
  /** The titles of the sections around this one, from the outside to the inside, and its own. */
  readonly path: readonly string[];
  readonly rows: Row[];
  /** The text without the examples. */
  text: string;
  /** The code of the examples. */
  code: string;
};

/** A name in backticks outside the examples, such as `length`, `start()` or `--name <name>`. */
export type Name = { readonly code: string; readonly name: string; readonly line: number };

export type Page = {
  readonly name: string;
  readonly text: string;
  readonly sections: readonly Section[];
  readonly examples: readonly Example[];
  readonly names: readonly Name[];
  readonly links: readonly string[];
  readonly anchors: ReadonlySet<string>;
};

const CODE = /`([^`]+)`/g;

export const listCode = (text: string) => [...text.matchAll(CODE)].map(([, code = ""]) => code);

const readNames = (text: string, line: number): readonly Name[] =>
  listCode(text).flatMap((code) => {
    const [, path = ""] = /^(-{0,2}[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(.*\))?(?: <.*>)?$/.exec(code) ?? [];
    const name = path.split(".").at(-1);

    return name ? [{ code, name, line }] : [];
  });

const cleanTitle = (title: string) =>
  title
    .replaceAll("`", "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();

/** The anchor that GitHub gives to a title. */
const createAnchor = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

export const readPage = (name: string, text: string): Page => {
  const sections: Section[] = [{ title: "", path: [], rows: [], text: "", code: "" }];
  const examples: Example[] = [];
  const names: Name[] = [];
  const anchors = new Set<string>();
  const levels: { readonly level: number; readonly title: string }[] = [];
  let header: readonly string[] | null = null;
  let fence: { readonly mark: string; readonly language: string; readonly indent: string; readonly line: number } | null = null;
  let code: string[] = [];
  let before = "";

  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const mark = /^(\s*)(```+)\s*([\w-]*)\s*$/.exec(line);
    const section = sections.at(-1) as Section;

    if (fence) {
      if (mark?.[2] === fence.mark && mark[3] === "") {
        const file = listCode(before).findLast((word) => word.endsWith(`.${fence?.language}`)) ?? null;

        examples.push({ language: fence.language, code: `${code.join("\n")}\n`, file, line: fence.line });
        section.code += `${code.join("\n")}\n`;
        fence = null;
        code = [];
        before = "";
      } else code.push(line.startsWith(fence.indent) ? line.slice(fence.indent.length) : line.trimStart());
      continue;
    }

    if (mark) {
      fence = { indent: mark[1] ?? "", mark: mark[2] ?? "", language: mark[3] ?? "", line: index + 1 };
      header = null;
      continue;
    }

    names.push(...readNames(line, index + 1));

    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);

    if (heading) {
      const level = heading[1]?.length ?? 1;
      const title = cleanTitle(heading[2] ?? "");
      const anchor = createAnchor(title);
      let unique = anchor;

      for (let count = 1; anchors.has(unique); count++) unique = `${anchor}-${count}`;
      anchors.add(unique);
      while ((levels.at(-1)?.level ?? 0) >= level) levels.pop();
      levels.push({ level, title });
      sections.push({ title, path: levels.map((entry) => entry.title), rows: [], text: "", code: "" });
      header = null;
      before = "";
      continue;
    }

    section.text += `${line}\n`;
    if (line.trim()) before = line;

    if (!line.trim().startsWith("|")) header = null;
    else if (header === null) header = splitRow(line);
    else if (!/^[\s|:-]+$/.test(line)) {
      const cells = splitRow(line);
      const names = listCode(cells[0] ?? "");

      section.rows.push({
        names,
        cells: Object.fromEntries(header.map((title, column) => [title.toLowerCase(), cells[column] ?? ""])),
        text: line,
      });
    }
  }

  const prose = sections.map((section) => section.text.replace(/`[^`\n]*`/g, "")).join("\n");
  const links = [...prose.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)].map(([, link = ""]) => link);

  return { name, text, sections, examples, names, links, anchors };
};
