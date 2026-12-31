export type Token = { readonly text: string; readonly start: number; readonly end: number; /** A new line follows it. */ readonly isLast: boolean };

const SPACE = /(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)+/y;
const NUMBER = /0[xob][\da-f_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?\d+)?n?/iy;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const STRING = /"(?:[^"\\\n]|\\[^])*"?|'(?:[^'\\\n]|\\[^])*'?/y;
const PATTERN = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const OPERATOR = />>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\*\*|<<|>>|[^]/y;
const BEFORE_PATTERN = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "do", "else", "yield", "await"]);

const matchAt = (pattern: RegExp, text: string, start: number) => {
  pattern.lastIndex = start;

  return pattern.exec(text)?.[0] ?? "";
};

const findTemplateEnd = (text: string, start: number): number => {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") index++;
    else if (text[index] === "`") return index + 1;
    else if (text.startsWith("${", index)) {
      let depth = 0;

      for (const token of readTokens(text, index + 1)) {
        depth += token.text === "{" ? 1 : token.text === "}" ? -1 : 0;
        index = token.end - 1;
        if (depth === 0) break;
      }
    }
  }

  return text.length;
};

const canStartPattern = (before: string | undefined) =>
  before === undefined || BEFORE_PATTERN.has(before) || !/[\p{L}\p{N}_$)\]}"'`]$/u.test(before);

function* readTokens(text: string, start = 0): Generator<Omit<Token, "isLast">> {
  let position = start;
  let before: string | undefined;

  while (position < text.length) {
    position += matchAt(SPACE, text, position).length;
    if (position >= text.length) return;

    const letter = text[position] ?? "";
    const found =
      letter === "`"
        ? text.slice(position, findTemplateEnd(text, position))
        : matchAt(NUMBER, text, position) ||
          matchAt(WORD, text, position) ||
          matchAt(STRING, text, position) ||
          (letter === "/" && canStartPattern(before) ? matchAt(PATTERN, text, position) : "") ||
          matchAt(OPERATOR, text, position);

    yield { text: found, start: position, end: position + found.length };
    position += found.length;
    before = found;
  }
}

/** The parts of JavaScript, TypeScript or QML, without the comments. */
export const tokenize = (text: string): readonly Token[] => {
  const tokens = [...readTokens(text)];

  return tokens.map((token, index) => ({ ...token, isLast: /\n/.test(text.slice(token.end, tokens[index + 1]?.start ?? text.length)) || index === tokens.length - 1 }));
};

/** Leaves out what a formatter adds and removes. */
export const isLayout = ({ text, isLast }: Token, next: Token | undefined) =>
  (text === "," && next !== undefined && ")]}".includes(next.text)) || (text === ";" && (isLast || next?.text === "}"));
