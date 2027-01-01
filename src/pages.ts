import { type Token, type Tokens, lexer, walkTokens } from "marked";

/** Code between backticks, such as `length`, `start()` or `--port <port>`. */
export type Example = { readonly language: string; readonly code: string; /** The file name in the text above it. */ readonly file: string | null };

/** `<!-- api: NAME -->` and the table or the block of code behind it. */
export type ApiBlock = {
  readonly name: string;
  readonly token: Tokens.Table | Tokens.Code | null;
  /** The places of the marker and of the token in the parts of the page. */
  readonly marker: number;
  readonly part: number;
};

/** The text between one heading and the next one. The lock remembers each section on its own. */
export type Section = {
  /** Such as `Options#travel`. The text before the first heading has the name of the page. */
  readonly key: string;
  /** The titles from the outside to the inside, and its own. */
  readonly path: readonly string[];
  readonly text: string;
  readonly codes: readonly string[];
  readonly prose: string;
  readonly examples: readonly Example[];
  readonly links: readonly string[];
  readonly blocks: readonly ApiBlock[];
  /** The names in `<!-- code: … -->`, which decides what the section is about. `null` without this comment. */
  readonly marks: readonly string[] | null;
  /** The names in `<!-- also code: … -->`, which come on top of what the section names. */
  readonly extras: readonly string[];
};

export type Page = {
  readonly name: string;
  /** Its place on the disk. */
  readonly file: string;
  readonly sections: readonly Section[];
  readonly anchors: ReadonlySet<string>;
  /** The page as pieces of text that make up the whole. */
  readonly parts: readonly string[];
};

const MARK = /^\s*<!--\s*(api|code|also code):\s*((?!-->)\S(?:(?!-->)[^])*?)\s*-->\s*$/;
const MARK_WORDS = ["api", "code", "alsocode"];

/** Whether a word is another one with one letter too many, too few or wrong, or with two letters in the wrong order. */
const isAlmost = (word: string, right: string) => {
  const from = [...word].findIndex((letter, index) => letter !== right[index]);
  const start = from < 0 ? word.length : from;
  const [end, rightEnd] = [word.slice(start), right.slice(start)];

  return word === right || end.slice(1) === rightEnd || end === rightEnd.slice(1) || (end.slice(1) === rightEnd.slice(1) && start > 0) || (end.slice(2) === rightEnd.slice(2) && end[0] === rightEnd[1] && end[1] === rightEnd[0]);
};

/** Something that only a marker has after the colon, such as `main.ts#rate`, `src/limits` or `none`. */
const PLACES = /^(?:none|[\w./*-]*(?:[/#][\w.*:-]+|\.(?:[cm]?[jt]sx?|json|qml|py|ya?ml|toml))(?:\s*,|\s*$))/;

/** Finds the comments that someone meant as a marker, also with a mistake in them, such as `<!-- also-code: a -->`, `<!-- cdoe: a -->` or `<!-- code a -->`. */
const isMarkerLike = (html: string) =>
  [...html.matchAll(/<!--([^]*?)(?:-->|$)/g)].some(([, comment = ""]) => {
    const [, text, after = ""] = /^\s*([a-z][a-z\s_-]*?)\s*[:=]\s*([^]*)$/i.exec(comment) ?? [];

    if (text !== undefined) {
      const word = text.toLowerCase().replace(/[\s_-]/g, "");

      // `mode: dark` is another word, and `xode: main.ts` is not.
      return MARK_WORDS.some((right) => isAlmost(word, right) || (word.slice(1) === right.slice(1) && PLACES.test(after)));
    }

    const [, names] = /^\s*(?:apis?|(?:also[\s_-]*)?codes?)(?![\w-])([^]*)$/i.exec(comment) ?? [];

    // A comment such as `Code sample for the docs` is a sentence, and no list of names.
    return names !== undefined && names.split(",").every((name) => !/\s/.test(name.trim()));
  });

const decode = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name] ?? "");

/** The anchor that GitHub gives to a title. */
const createAnchor = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

const readPlain = (tokens: readonly Token[]): string => tokens.map((token) => ("tokens" in token && token.tokens ? readPlain(token.tokens) : token.type === "image" ? "" : decode("text" in token ? String(token.text) : ""))).join("");

/** The attributes of each tag. A browser shows nothing of a comment. */
const listAttributes = (html: string) =>
  [...html.replace(/<!--[^]*?(?:-->|$)/g, "").matchAll(/<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)/gi)].flatMap(([, tag = "", inner = ""]) =>
    [...inner.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map(([, name = "", double, single, bare]) => ({ tag: tag.toLowerCase(), name: name.toLowerCase(), value: decode(double ?? single ?? bare ?? "") })),
  );

const readTokens = (tokens: Token[]) => {
  const codes: string[] = [];
  const links: string[] = [];
  const prose: string[] = [];
  const examples: { code: string; language: string; above: string }[] = [];
  let above = "";

  walkTokens(tokens, (token) => {
    // A list holds its texts and examples in one token.
    if (token.type === "paragraph" || token.type === "list_item" || (token.type === "text" && "tokens" in token)) above = token.type === "list_item" ? "" : token.raw;
    if (token.type === "codespan") codes.push(decode((token as Tokens.Codespan).text));
    else if (token.type === "link" || token.type === "image") links.push((token as Tokens.Link).href);
    else if (token.type === "code") examples.push({ code: `${(token as Tokens.Code).text}\n`, language: (token as Tokens.Code).lang?.trim().split(/\s+/)[0]?.toLowerCase() ?? "", above });
    else if (token.type === "html") {
      for (const { name: attribute, value } of listAttributes(token.raw)) {
        if (/^(?:href|src)$/.test(attribute) && value !== "") links.push(value);
        // Each picture of the list can have its size behind it.
        if (attribute === "srcset") links.push(...value.split(",").map((item) => item.trim().split(/\s/)[0] ?? "").filter((link) => link !== ""));
      }
    }
    else if (token.type === "text" && !("tokens" in token && token.tokens)) {
      const { text } = token as Tokens.Text;

      prose.push(text);
      // Only a wiki has links such as [[Home]], and Markdown does not know them.
      for (const [, link = ""] of text.matchAll(/\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]/g)) links.push(link.trim().replaceAll(" ", "-"));
    }
  });

  return { codes, links, prose: decode(prose.join(" ")), examples };
};

/** The word behind the language of a block that `write` made. Without it, the block belongs to the person who wrote the page. */
export const GENERATED = "generated";

const isGeneratedCode = ({ lang = "" }: Tokens.Code) => lang.trim().split(/\s+/).includes(GENERATED);

export const readPage = (name: string, source: string, file = ""): Page => {
  const text = source.replaceAll("\r\n", "\n");
  const tokens = lexer(text);
  const parts = tokens.map(({ raw }) => raw);
  const anchors = new Set<string>();
  const levels: { readonly level: number; readonly title: string }[] = [];
  const groups: { key: string; path: readonly string[]; from: number; to: number }[] = [{ key: name, path: [name], from: 0, to: 0 }];

  if (parts.join("") !== text) throw new Error(`${name} cannot be split into parts. Check the page for unusual characters.`);

  walkTokens(tokens, (token) => {
    if (token.type === "html") for (const { tag, name: attribute, value } of listAttributes(token.raw)) if (attribute === "id" || (attribute === "name" && tag === "a")) anchors.add(value);
  });
  for (const [index, token] of tokens.entries()) {
    const last = groups.at(-1) as (typeof groups)[number];

    if (token.type === "heading") {
      const { depth, tokens: inner = [] } = token as Tokens.Heading;
      const title = readPlain(inner).trim();
      const anchor = createAnchor(title);
      let unique = anchor;

      for (let count = 1; anchors.has(unique); count++) unique = `${anchor}-${count}`;
      anchors.add(unique);
      while ((levels.at(-1)?.level ?? 0) >= depth) levels.pop();
      levels.push({ level: depth, title });
      groups.push({ key: `${name}#${unique}`, path: [name, ...levels.map((entry) => entry.title)], from: index, to: index + 1 });
    } else last.to = index + 1;
  }

  const sections = groups
    .map(({ key, path, from, to }): Section => {
      const own = tokens.slice(from, to);
      const blocks: ApiBlock[] = [];
      const marks: string[] = [];
      const extras: string[] = [];
      const examples: Example[] = [];
      let isMarked = false;

      walkTokens(own, (token) => {
        if (token.type !== "html" || !isMarkerLike(token.raw) || (own.includes(token) && MARK.test(token.raw))) return;

        throw new Error(`${key}: ${token.raw.trim()} is not a marker. Write it as <!-- code: name -->, on a line of its own, and not in a list, a quote or a sentence.`);
      });
      for (const [index, token] of own.entries()) {
        if (token.type === "html") {
          const [, kind, value = ""] = MARK.exec(token.raw) ?? [];

          if (kind === "also code") extras.push(...value.split(",").map((item) => item.trim()));
          if (kind === "code") {
            isMarked = true;
            marks.push(...value.split(",").map((item) => item.trim()));
          }
          if (kind === "api") {
            const next = own.findIndex((other, place) => place > index && other.type !== "space");
            const found = own[next];
            // An example can follow the marker, and nothing may write over it.
            const isBlock = found?.type === "table" || (found?.type === "code" && isGeneratedCode(found as Tokens.Code));

            blocks.push({ name: value, marker: from + index, token: isBlock ? (found as Tokens.Table) : null, part: from + (isBlock ? next : index) });
          }
        }
      }

      if ([...marks, ...extras].includes("none") && marks.length + extras.length > 1) throw new Error(`${key}: the marker with none needs to be the only one, and without other names`);
      if (extras.includes("none")) throw new Error(`${key}: write <!-- code: none -->, because nothing can come on top of none`);

      const isGenerated = (token: Token) => token.type === "code" && blocks.some((block) => block.token === token);

      let before = "";

      for (const token of own) {
        if (isGenerated(token)) continue;

        const inner = readTokens([token]);

        for (const { code, language, above } of inner.examples) {
          examples.push({ language, code, file: (above || before).match(/[\w./-]+\.\w+(?=`)/g)?.findLast((word) => word.replace(/\.[cm]([jt]s)$/, ".$1").endsWith(`.${language}`)) ?? null });
        }
        if (token.type !== "space") before = token.raw;
      }

      const { codes, links, prose } = readTokens(own.filter((token) => !isGenerated(token)));

      return { key, path, text: parts.slice(from, to).join(""), codes, prose, links, examples, blocks, marks: isMarked ? marks : null, extras };
    })
    .filter(({ text: own }, index) => index > 0 || own.trim() !== "");

  return { name, file, sections, anchors, parts };
};
