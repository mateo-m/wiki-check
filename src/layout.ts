/** A place in a text, and what stands there instead. */
export type Edit = { readonly start: number; readonly end: number; readonly text: string };

/** Of two edits in one place, the longer one counts, after one that only adds something. */
export const sortEdits = (edits: readonly Edit[]): readonly Edit[] => {
  const isAdded = (edit: Edit) => edit.start === edit.end;

  return [...edits].sort((a, b) => a.start - b.start || Number(isAdded(b)) - Number(isAdded(a)) || b.end - a.end);
};

/** The place of the first item that does not start before a position. A file can have thousands of parts, and each one needs only its own items. */
export const findFirst = (items: readonly { readonly start: number }[], position: number) => {
  let low = 0;
  let high = items.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if ((items[middle] as { readonly start: number }).start < position) low = middle + 1;
    else high = middle;
  }

  return low;
};

/** Writes a piece of a text with the sorted edits inside it. */
export const rewrite = (text: string, start: number, end: number, edits: readonly Edit[]): string => {
  let position = Math.max(start, 0);
  let result = "";

  for (let index = findFirst(edits, start); index < edits.length; index++) {
    const edit = edits[index] as Edit;

    if (edit.start >= end) break;
    // An edit of the whole piece belongs to what is around it, and so does one that only adds something before it.
    if (edit.start < position || edit.end > end || (edit.start === start && (edit.end === end || edit.end === start))) continue;
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }

  return result + text.slice(position, Math.max(end, position));
};

/** A piece of code that is no space and no comment. */
export type Piece = {
  readonly start: number;
  readonly end: number;
  /** What stands before it instead of the space. */
  readonly before: string;
  /** Leaves out the piece itself, such as the last comma of a list. */
  readonly isDropped?: boolean;
};

const COMMENT_OR_SPACE = /\/\*[^]*?\*\/|\/\/[^\n]*|\s+/g;

/** The comments and the space of a file, as edits that leave them out. Something else between two pieces stays, so no reader can lose it. */
export const listLayout = (text: string, pieces: readonly Piece[]): readonly Edit[] => {
  let position = 0;

  return [...pieces, { start: text.length, end: text.length, before: "" }].map(({ start, end, before, isDropped = false }) => {
    const gap = text.slice(position, start).replace(COMMENT_OR_SPACE, "");
    const edit = { start: position, end: isDropped ? end : start, text: isDropped ? gap : `${gap}${before}` };

    position = end;

    return edit;
  });
};
