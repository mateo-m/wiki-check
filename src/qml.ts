import { type Token, tokenize } from "./tokens.js";

export type QmlMember = {
  readonly kind: "property" | "signal" | "method" | "enum" | "binding" | "object" | "group" | "other";
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** Without the members of a child or a group. */
  readonly tokens: readonly Token[];
  readonly type?: string;
  readonly modifiers?: readonly string[];
  /** The code after the colon, as it is in the file. */
  readonly value?: string | undefined;
  /** As they are in the file, such as `int count` in a signal. */
  readonly parameters?: readonly string[];
  /** The object that the member holds. In a group such as `anchors { left: … }`, it has no type. */
  readonly child?: QmlObject;
};

export type QmlObject = { readonly type: string; readonly id: string | null; /** The place behind the open bracket. */ readonly open: number; readonly members: readonly QmlMember[] };

/** The members of an object, with those of a group under their full names. `anchors { left: a }` is the same as `anchors.left: a`. */
export const listMembers = ({ members }: Pick<QmlObject, "members">): readonly QmlMember[] =>
  members.flatMap((member) => (member.kind === "group" && member.child ? listMembers(member.child).map((inner) => ({ ...inner, name: `${member.name}.${inner.name}` })) : [member]));

const OPEN = new Set(["{", "(", "["]);
const CLOSE = new Set(["}", ")", "]"]);
const MODIFIERS = new Set(["default", "readonly", "required", "final", "override", "virtual"]);
const WORD = /^[\p{L}_$]/u;
/** An expression goes on when a line ends with one of these, or when the next line starts with one of the second list. */
const GOES_ON = /^(?:(?!\+\+$|--$)[-+*/%&|^!~<>=?:.,]+|instanceof|in|typeof|new|void|return|else|do)$/;
/** Their statement can be on the line behind the brackets. */
const CONDITIONS = new Set(["if", "while", "for", "with"]);
const CONTINUES = /^(?:[-*/%&|^<>=?:.,]+|\+|instanceof|in|else|catch|finally)$/;

export const parseQml = (text: string): { readonly header: readonly Token[]; readonly root: QmlObject | null; readonly tokens: readonly Token[]; /** `false` when a part is no QML that this reader knows. */ readonly isRight: boolean; /** `true` when a comment could be code, or the other way around. */ readonly isUnclear: boolean } => {
  const { tokens, isUnclear } = tokenize(text, true);
  let position = 0;
  let isRight = true;

  const peek = (offset = 0) => tokens[position + offset]?.text ?? "";
  const isWord = (offset = 0) => WORD.test(peek(offset));

  /** Moves behind the bracket that closes the one at the position. */
  const skipBrackets = () => {
    let depth = 0;

    do {
      depth += OPEN.has(peek()) ? 1 : CLOSE.has(peek()) ? -1 : 0;
      position++;
    } while (depth > 0 && position < tokens.length);
  };

  const skipExpression = () => {
    const first = position;

    while (position < tokens.length && (peek() !== ";" || peek(1) === "else") && peek() !== "}") {
      const isCondition = peek() === "(" && position > first && CONDITIONS.has(peek(-1));

      if (OPEN.has(peek())) skipBrackets();
      else position++;

      const before = tokens[position - 1];

      if (before?.isLast && !isCondition && !GOES_ON.test(before.text) && !CONTINUES.test(peek())) break;
    }
    if (peek() === ";") position++;
  };

  const getEnd = () => tokens[position - 1]?.end ?? text.length;

  const readPath = () => {
    let path = peek();

    position++;
    while (peek() === "." && isWord(1)) {
      path += `.${peek(1)}`;
      position += 2;
    }

    return path;
  };

  /** Tells whether an object such as `QtQuick.Item {` or `Behavior on x {` starts at the position. */
  const isObjectAhead = () => {
    let offset = 0;

    if (!isWord()) return false;
    while (peek(offset + 1) === "." && isWord(offset + 2)) offset += 2;
    if (!/^\p{Lu}/u.test(peek(offset))) return false;

    return peek(offset + 1) === "{" || (peek(offset + 1) === "on" && isWord(offset + 2));
  };

  /** Reads what is between the open bracket at the position and the one that closes it. */
  const readMembers = () => {
    const open = tokens[position]?.end ?? text.length;
    const members: QmlMember[] = [];

    position++;
    while (position < tokens.length && peek() !== "}") {
      if (peek() === ";" || peek() === ",") position++;
      else members.push(readMember());
    }
    position++;

    return { open, members };
  };

  const readObject = (): QmlObject & { readonly head: readonly Token[]; readonly target: string | null } => {
    const start = position;
    const type = readPath();
    let target: string | null = null;

    if (peek() === "on") {
      position++;
      target = readPath();
    }

    const head = tokens.slice(start, position);
    const { open, members } = readMembers();
    const id = members.find(({ kind, name }) => kind === "binding" && name === "id");

    return { type, open, id: id?.value ?? null, members: members.filter((member) => member !== id), head: [...head, ...(id?.tokens ?? [])], target };
  };

  const readValue = (start: number) => {
    const first = tokens[position]?.start ?? text.length;
    const valueStart = position;

    skipExpression();

    const last = tokens[position - 1]?.text === ";" ? position - 2 : position - 1;

    return { value: last < valueStart ? "" : text.slice(first, tokens[last]?.end), tokens: tokens.slice(start, position) };
  };

  const readChild = (start: number, name: string | null, extra: Omit<QmlMember, "kind" | "name" | "start" | "end" | "tokens" | "child"> = {}): QmlMember => {
    const before = tokens.slice(start, position);
    const { head, target, ...child } = readObject();
    const own = name ?? (target ? `${child.type}.on.${target}` : (child.id ?? child.type));

    return { ...extra, kind: extra.type === undefined ? "object" : "property", name: own, start: tokens[start]?.start ?? 0, end: getEnd(), tokens: [...before, ...head], child };
  };

  function readMember(): QmlMember {
    const start = position;
    const place = tokens[start]?.start ?? 0;
    const modifiers: string[] = [];
    const finish = () => tokens.slice(start, position);

    while (MODIFIERS.has(peek()) && isWord(1)) {
      modifiers.push(peek());
      position++;
    }

    if (peek() === "property" && isWord(1)) {
      position++;

      let type = readPath();

      if (peek() === "<") {
        type += `<${peek(1)}>`;
        position += 3;
      }

      const name = peek();

      position++;
      if (peek() !== ":") {
        if (peek() === ";") position++;

        return { kind: "property", name, start: place, end: getEnd(), tokens: finish(), type, modifiers };
      }
      position++;
      if (isObjectAhead()) return readChild(start, name, { type, modifiers });

      const { value } = readValue(start);

      return { kind: "property", name, start: place, end: getEnd(), tokens: finish(), type, modifiers, value };
    }

    if ((peek() === "signal" || peek() === "function") && isWord(1)) {
      const kind = peek() === "signal" ? "signal" : "method";

      position++;

      const name = peek();
      const parameters: string[] = [];

      position++;
      if (peek() === "(") {
        const open = position;

        skipBrackets();
        parameters.push(...splitParameters(tokens.slice(open + 1, position - 1)).map((part) => text.slice(part[0]?.start, part.at(-1)?.end)));
      }
      if (kind === "method") {
        while (position < tokens.length && peek() !== "{") position++;
        skipBrackets();
      }

      return { kind, name, start: place, end: getEnd(), tokens: finish(), parameters };
    }

    if ((peek() === "enum" && isWord(1)) || (peek() === "component" && isWord(1) && peek(2) === ":")) {
      const isEnum = peek() === "enum";
      const name = peek(1);

      position += isEnum ? 2 : 3;
      if (!isEnum) return readChild(start, name);

      const open = tokens[position]?.start;

      skipBrackets();

      return { kind: "enum", name, start: place, end: getEnd(), tokens: finish(), value: text.slice(open, tokens[position - 1]?.end) };
    }

    if (isObjectAhead()) return readChild(start, null);

    if (isWord()) {
      const name = readPath();

      if (peek() === ":") {
        position++;
        if (isObjectAhead()) return readChild(start, name);

        const { value } = readValue(start);

        return { kind: "binding", name, start: place, end: getEnd(), tokens: finish(), value };
      }
      if (peek() === "{") {
        const head = finish();
        const group = readMembers();

        return { kind: "group", name, start: place, end: getEnd(), tokens: head, child: { type: "", id: null, ...group } };
      }
    }

    isRight = false;
    if (position === start) {
      if (OPEN.has(peek())) skipBrackets();
      else position++;
    }

    return { kind: "other", name: "?", start: place, end: getEnd(), tokens: finish() };
  }

  while (position < tokens.length && !isObjectAhead()) position++;

  const before = tokens.slice(0, position);

  if (position >= tokens.length) return { header: before, root: null, tokens, isRight, isUnclear };

  const { head, target: _, ...root } = readObject();

  return { header: [...before, ...head, ...tokens.slice(position)], root, tokens, isRight, isUnclear };
};

const splitParameters = (tokens: readonly Token[]): readonly (readonly Token[])[] => {
  const parts: Token[][] = [[]];
  let depth = 0;

  for (const token of tokens) {
    depth += OPEN.has(token.text) ? 1 : CLOSE.has(token.text) ? -1 : 0;
    if (depth === 0 && token.text === ",") parts.push([]);
    else parts.at(-1)?.push(token);
  }

  return parts.filter((part) => part.length > 0);
};
