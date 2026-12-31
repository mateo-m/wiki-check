import type { Command } from "./api.js";

type Option = { readonly name: string; readonly hasValue: boolean; readonly isRequired: boolean };
type Word = { readonly text: string; readonly isFree: boolean; readonly isOptional: boolean; readonly isRepeated: boolean };
type Form = { readonly options: readonly Option[]; readonly words: readonly Word[] };

/** Reads the forms after `Usage:`, one for each line that starts with the name of the command. */
const readForms = ({ name, usage }: Command): readonly Form[] => {
  const [, text = ""] = /usage:\s*([^]*?)(?:\n\s*\n|$)/i.exec(usage) ?? [];
  const forms = text.split(new RegExp(`(?:^|\\n)\\s*(?=${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$))`)).filter((form) => form.trim() !== "");
  // argparse of Python shows the options of `[options]` in a list below.
  const listed = [...usage.matchAll(/^\s+(?:-\w,?\s+)?(--?[\w-]+)(?:[ =]([<[A-Z][^\s]*))?/gm)].map(([, option = "", value]) => ({ name: option, hasValue: value !== undefined, isRequired: false }));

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
        const choices = inner.split("|").map((item) => item.trim());

        for (const choice of choices) {
          const [option = "", value] = choice.split(/[ =]+/);
          const isNextValue = !isOptional && value === undefined && /^<|^[A-Z]+$/.test(parts[index + 1] ?? "");

          options.push({ name: option, hasValue: value !== undefined || isNextValue, isRequired: !isOptional && choices.length === 1 });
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
  const names = new Set<string>();

  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";

    if (!/^--?[A-Za-z]/.test(arg)) {
      given.push(arg);
      continue;
    }

    const [, name = "", value] = /^([^=]+)(?:=([^]*))?$/.exec(arg) ?? [];
    const option = options.find((other) => other.name === name);

    if (!option) return `has no option ${name}`;
    names.add(name);
    if (!option.hasValue && value !== undefined) return `takes no value for ${name}`;
    if (!option.hasValue || value !== undefined) continue;
    index++;
    if (index >= args.length || /^--[A-Za-z]/.test(args[index] ?? "")) return `needs a value after ${name}`;
  }

  const absent = options.find(({ name, isRequired }) => isRequired && !names.has(name));

  if (absent) return `needs ${absent.name}`;
  for (const [index, word] of words.entries()) {
    const text = given[index];

    if (text === undefined) return word.isOptional ? null : `needs ${word.text}`;
    if (!word.isFree && !word.text.split("|").includes(text)) return `does not know ${text}`;
  }

  return given.length > words.length && !words.at(-1)?.isRepeated ? `does not know ${given[words.length]}` : null;
};

/** The parts of a command line. A placeholder such as `<app folder>` is one part. */
export const splitWords = (line: string) => line.match(/(?:<[^>]*>|"[^"]*"|'[^']*'|[^\s"'])+/g) ?? [];

/** The commands in a text for the shell, without comments. A line that ends with a backslash goes on in the next one. */
export const splitCommands = (code: string): readonly string[] => {
  const commands: string[] = [];
  let quote = "";
  let command = "";

  const finish = () => {
    const [, text = ""] = /^\s*(?:(?:\$|>|PS[^>]*>)\s+)?(?:[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*([^]*?)\s*$/.exec(command) ?? [];

    if (text !== "") commands.push(text);
    command = "";
  };

  for (const [char] of code.replace(/[\\^`]\n\s*/g, " ").matchAll(/<[\w-][^>\n]*>|&&|\|\||[^]/g)) {
    const isComment = quote === "#";

    if (isComment && char !== "\n") continue;
    if (isComment || (quote === "" && /^(?:\n|;|&&?|\|\|?)$/.test(char))) {
      quote = "";
      finish();
    } else if (quote === "" && char === "#" && /(?:^|\s)$/.test(command)) quote = "#";
    else {
      if (char === quote) quote = "";
      else if (quote === "" && (char === '"' || char === "'")) quote = char;
      command += char;
    }
  }
  finish();

  return commands;
};

type Call = { readonly name: string; readonly args: readonly string[]; /** `bun run NAME` starts a script of the project. */ readonly isScript: boolean };

const RUNNERS = /^(?:bunx|npx|pnpx|uvx|bun x|pnpm dlx|yarn dlx|npm exec|pipx run|uv run|uv tool run)(?= |$)/;
/** The options of the runners that take the next word. */
const RUNNER_VALUES = /^(?:-p|--package|--from|--with|--python|--index-url|-c|--call)$/;

/** Finds the program that a line starts, also behind `bunx`, `uvx`, `npm exec` or `python -m`. */
export const readCall = (line: string): Call => {
  const words = splitWords(line);
  const [first = "", second = "", third = ""] = words;

  if (/^(?:bun|npm|pnpm|yarn)$/.test(first) && second === "run") return { name: third, args: words.slice(words[3] === "--" ? 4 : 3), isScript: true };
  if (/^(?:python[\d.]*|py)$/.test(first) && second === "-m") return { name: third.replaceAll("_", "-"), args: words.slice(3), isScript: false };

  const [runner] = RUNNERS.exec(words.join(" ")) ?? [];
  let start = runner ? runner.split(" ").length : 0;

  while (runner && words[start]?.startsWith("-")) start += RUNNER_VALUES.test(words[start] ?? "") ? 2 : 1;

  const name = (words[start] ?? "").replace(/^["']|["']$/g, "").replace(/(?<=.)@[^/]*$/, "");
  const isPath = name.includes("/") && !name.startsWith("@");

  return { name: isPath ? (name.split("/").at(-1) ?? "").replace(/\.(?:exe|cmd)$/, "") : name, args: words.slice(start + (runner && words[start + 1] === "--" ? 2 : 1)), isScript: false };
};

/** Compares a call with the usage text of the command. Returns `null` when one form of the usage fits. A sentence can name a subcommand without what it needs, as in "Run `qml-ota check`". */
export const findCallProblem = (command: Command, args: readonly string[], isMention = false): string | null => {
  const isHelp = args.length === 0 || args.some((arg) => /^(?:--help|-h|--version)$/.test(arg) && command.usage.includes(arg));

  if (isHelp) return null;

  // Brackets show an optional part, as in the usage text itself.
  const plain = args.map((arg) => arg.replace(/^\[|\]$/g, "")).filter((arg) => arg !== "..." && arg !== "");
  const forms = readForms(command);
  // Only the form of the same subcommand can tell what is wrong with the rest.
  const same = forms.filter(({ words: [first] }) => first && !first.isFree && first.text.split("|").includes(plain[0] ?? ""));
  const problems = (same.length > 0 ? same : forms).map((form) => findProblemOf(form, plain));

  if (problems.includes(null)) return null;
  if (isMention && same.length > 0 && !plain.some((arg) => arg.startsWith("-")) && problems.some((problem) => problem?.startsWith("needs "))) return null;

  return problems.find((problem) => problem?.startsWith("has no option")) ?? problems[0] ?? "has no usage line";
};
