import type { Command } from "./api.js";

type Option = { readonly name: string; readonly hasValue: boolean };
type Word = { readonly text: string; readonly isFree: boolean; readonly isOptional: boolean; readonly isRepeated: boolean };
type Form = { readonly options: readonly Option[]; readonly words: readonly Word[] };

/** Reads the forms after `Usage:`, one for each line that starts with the name of the command. */
const readForms = ({ name, usage }: Command): readonly Form[] => {
  const [, text = ""] = /usage:\s*([^]*?)(?:\n\s*\n|$)/i.exec(usage) ?? [];
  const forms = text.split(new RegExp(`(?:^|\\n)\\s*(?=${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$))`)).filter((form) => form.trim() !== "");
  // argparse of Python shows the options of `[options]` in a list below.
  const listed = [...usage.matchAll(/^\s+(?:-\w,?\s+)?(--?[\w-]+)(?:[ =]([<[A-Z][^\s]*))?/gm)].map(([, option = "", value]) => ({ name: option, hasValue: value !== undefined }));

  return forms.map((form) => {
    const parts = form.trim().slice(name.length).match(/\[[^\]]*\](?:\.\.\.)?|\([^)]*\)|<[^>]*>(?:\.\.\.)?|\S+/g) ?? [];
    const options: Option[] = [];
    const words: Word[] = [];

    for (let index = 0; index < parts.length; index++) {
      const part = parts[index] ?? "";
      const isOptional = part.startsWith("[");
      const inner = part.replace(/^[[(]|[\])](?:\.\.\.)?$/g, "").trim();

      if (/^options$/i.test(inner)) options.push(...listed);
      else if (inner.startsWith("-")) {
        for (const choice of inner.split("|").map((item) => item.trim())) {
          const [option = "", value] = choice.split(/[ =]+/);
          const isNextValue = !isOptional && value === undefined && /^<|^[A-Z]+$/.test(parts[index + 1] ?? "");

          options.push({ name: option, hasValue: value !== undefined || isNextValue });
          if (isNextValue) index++;
        }
      } else {
        const isFree = /^<|^[A-Z_]+$/.test(inner) || isOptional || !/^[\w|-]+$/.test(inner);

        words.push({ text: inner.replace(/\s*\.\.\.$/, ""), isFree, isOptional, isRepeated: /\.\.\./.test(part) });
      }
    }

    return { options, words };
  });
};

const findProblemOf = ({ options, words }: Form, args: readonly string[]): string | null => {
  const given: string[] = [];

  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";

    if (!/^--?[A-Za-z]/.test(arg)) {
      given.push(arg);
      continue;
    }

    const [name = "", value] = arg.split("=");
    const option = options.find((other) => other.name === name);

    if (!option) return `has no option ${name}`;
    if (option.hasValue && value === undefined) index++;
    if (option.hasValue && index >= args.length) return `needs a value after ${name}`;
  }

  for (const [index, word] of words.entries()) {
    const text = given[index];

    if (text === undefined) return word.isOptional ? null : `needs ${word.text}`;
    if (!word.isFree && !word.text.split("|").includes(text)) return `does not know ${text}`;
  }

  return given.length > words.length && !words.at(-1)?.isRepeated ? `does not know ${given[words.length]}` : null;
};

/** The parts of a command line. A placeholder such as `<app folder>` is one part. */
export const splitWords = (line: string) => line.match(/<[^>]*>|"[^"]*"|'[^']*'|[^\s]+/g) ?? [];

/** Compares a call with the usage text of the command. Returns `null` when one form of the usage fits. */
export const findCallProblem = (command: Command, args: readonly string[]): string | null => {
  const isHelp = args.length === 0 || args.some((arg) => /^(?:--help|-h|--version)$/.test(arg) && command.usage.includes(arg));

  if (isHelp) return null;

  // Brackets show an optional part, as in the usage text itself.
  const plain = args.map((arg) => arg.replace(/^\[|\]$/g, "")).filter((arg) => arg !== "..." && arg !== "");
  const forms = readForms(command);
  // Only the form of the same subcommand can tell what is wrong with the rest.
  const same = forms.filter(({ words: [first] }) => first && !first.isFree && first.text.split("|").includes(plain[0] ?? ""));
  const problems = (same.length > 0 ? same : forms).map((form) => findProblemOf(form, plain));

  if (problems.includes(null)) return null;

  return problems.find((problem) => problem?.startsWith("has no option")) ?? problems[0] ?? "has no usage line";
};
