import type { Command } from "./api.js";

type Option = { readonly name: string; readonly hasValue: boolean; readonly isRequired: boolean; /** The number of words in front of it. */ readonly after: number };
type Word = { readonly text: string; readonly isFree: boolean; readonly isOptional: boolean; readonly isRepeated: boolean };
type Form = { readonly options: readonly Option[]; readonly words: readonly Word[]; /** The reader of Python takes `-5` as a value. The one of Node.js takes it as an option. */ readonly hasNegatives: boolean };

/** Reads the forms after `Usage:`, one for each line that starts with the name of the command. */
const readForms = ({ name, usage }: Command): readonly Form[] => {
  const [, text = ""] = /usage:\s*([^]*?)(?:\n\s*\n|$)/i.exec(usage) ?? [];
  const forms = text.split(new RegExp(`(?:^|\\n)\\s*(?=${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$))`)).filter((form) => form.trim() !== "");
  // argparse of Python shows the options of `[options]` in a list below.
  const listed = [...usage.matchAll(/^\s+(?:-\w,?\s+)?(--?[\w-]+)(?:[ =]([<[A-Z][^\s]*))?/gm)].map(([, option = "", value]) => ({ name: option, hasValue: value !== undefined, isRequired: false }));

  // Only argparse of Python writes the word like this.
  const isArgparse = /^usage: /m.test(usage);

  return forms.map((form) => {
    const parts = form.trim().slice(name.length).match(/\[[^\]]*\](?:\.\.\.)?|\([^)]*\)|<[^>]*>(?:\.\.\.)?|\S+/g) ?? [];
    const options: Option[] = [];
    const words: Word[] = [];

    for (let index = 0; index < parts.length; index++) {
      const part = parts[index] ?? "";
      const isOptional = part.startsWith("[");
      const inner = part.replace(/^[[(]|[\])](?:\.\.\.)?$/g, "").trim();

      if (/^options$/i.test(inner)) options.push(...listed.map((option) => ({ ...option, after: words.length })));
      else if (inner.startsWith("-")) {
        const choices = inner.split("|").map((item) => item.trim());

        for (const choice of choices) {
          const [option = "", value] = choice.split(/[ =]+/);
          const isNextValue = !isOptional && value === undefined && /^<|^[A-Z]+$/.test(parts[index + 1] ?? "");

          options.push({ name: option, hasValue: value !== undefined || isNextValue, isRequired: !isOptional && choices.length === 1, after: words.length });
          if (isNextValue) index++;
        }
      } else {
        // argparse writes each value as a plain word, behind the options.
        const isFree = /^<|^[A-Z_]+$/.test(inner) || isOptional || !/^[\w|-]+$/.test(inner) || (isArgparse && options.length > 0);

        words.push({ text: inner.replace(/\s*\.\.\.$/, ""), isFree, isOptional, isRepeated: /\.\.\./.test(part) });
      }
    }

    return { options, words, hasNegatives: isArgparse };
  });
};

const startsOption = (text: string) => /^--?[A-Za-z]/.test(text);

/** What the reader of the program takes as an option. */
const isOption = (arg: string, hasNegatives: boolean) => /^-./.test(arg) && !(hasNegatives && /^-(?:\d+|\d*\.\d+)$|\s/.test(arg));

/** Compares a call with one form. `depth` is the number of subcommands that fit, such as 2 for `user add Ann` and `user add <name>`. */
const compareForm = ({ options, words, hasNegatives }: Form, args: readonly string[]): { readonly depth: number; readonly problem: string | null } => {
  const given: string[] = [];
  const names = new Set<string>();
  const mistakes: string[] = [];
  const firstFree = words.findIndex(({ isFree }) => isFree);
  const subcommands = firstFree < 0 ? words.length : firstFree;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";

    // Everything behind it is a value.
    if (arg === "--") {
      given.push(...args.slice(index + 1));
      break;
    }
    if (!isOption(arg, hasNegatives)) {
      given.push(arg);
      continue;
    }

    const [, name = "", value] = /^([^=]+)(?:=([^]*))?$/.exec(arg) ?? [];
    const option = options.find((other) => other.name === name);

    names.add(name);
    if (!option) {
      mistakes.push(`has no option ${name}`);
      continue;
    }

    const before = Math.min(option.after, subcommands);

    if (given.length < before) mistakes.push(`takes ${name} only after ${words[before - 1]?.text}`);
    if (!option.hasValue && value !== undefined) mistakes.push(`takes no value for ${name}`);
    else if (option.hasValue && value === undefined) {
      index++;
      // Both take `-h` as the next option, and `-` as a value.
      if (!args[index] || isOption(args[index] ?? "", hasNegatives)) mistakes.push(/^-\d/.test(args[index] ?? "") ? `needs ${name}=${args[index]} for a value that starts with a dash` : `needs a value after ${name}`);
    } else if (option.hasValue && value === "") mistakes.push(`needs a value after ${name}`);
  }

  const isWord = ({ text, isFree }: Word, index: number) => !isFree && text.split("|").includes(given[index] ?? "");
  const last = words.findIndex((word, index) => !isWord(word, index));
  const wrong = words.findIndex((word, index) => !word.isFree && given[index] !== undefined && !isWord(word, index));
  const absent = options.find(({ name, isRequired }) => isRequired && !names.has(name));
  const missing = words.find((word, index) => !word.isOptional && !given[index]);
  const hasMore = given.length > words.length && !words.at(-1)?.isRepeated;

  return {
    depth: last < 0 ? words.length : last,
    problem:
      wrong >= 0 ? `does not know ${given[wrong]}` : (mistakes[0] ?? (missing ? `needs ${missing.text}` : absent ? `needs ${absent.name}` : hasMore ? `does not know ${given[words.length]}` : null)),
  };
};

/** The parts of a command line. A placeholder such as `<app folder>` is one part. */
export const splitWords = (line: string) => line.match(/(?:<[^>]*>|"[^"]*"|'[^']*'|[^\s"'])+/g) ?? [];

/** The commands in a text for the shell, without comments. A line that ends with a backslash goes on in the next one. */
export const splitCommands = (code: string): readonly string[] => {
  const commands: string[] = [];
  let quote = "";
  let command = "";

  const finish = () => {
    const [, text = ""] = /^\s*(?:(?:\$|>|PS[^>]*>)\s+)?([^]*?)\s*$/.exec(command) ?? [];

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

/** The own commands of the package managers. Any other word, such as `dev` in `bun dev`, is a script of the project. */
const OWN_COMMANDS = new Set(
  "add adduser audit bin build cache ci config create dedupe deploy dlx doctor env exec explain feedback fetch fund help i import info init install install-test licenses link list ln login logout ls node outdated owner pack patch patch-commit pm prune publish rb rebuild remove repl rm root run search self-update server set setup store uninstall unlink up update upgrade upgrade-interactive version view why workspace workspaces x".split(" "),
);
const MANAGERS = /^(?:bun|pnpm|yarn)$/;

const RUNNERS = /^(?:bunx|npx|pnpx|uvx|bun x|pnpm dlx|yarn dlx|npm exec|pipx run|uv run|uv tool run)(?= |$)/;
/** The options of the runners that take the next word. */
const RUNNER_VALUES = /^(?:-p|--package|--from|--with|--python|--index-url|-c|--call)$/;

/** Programs that start the rest of the line, after options and values such as `CI=1`. */
const STARTERS = /^(?:env|sudo|time|nohup|exec)$/;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

const skipStarters = (words: readonly string[]): readonly string[] => {
  let start = 0;

  while (ASSIGNMENT.test(words[start] ?? "")) start++;
  while (STARTERS.test(words[start] ?? "")) {
    start++;
    while (/^-|^[A-Za-z_]\w*=/.test(words[start] ?? "")) start += /^-[ug]$/.test(words[start] ?? "") ? 2 : 1;
  }

  return words.slice(start);
};

/** What the shell gives to the program, such as `a b` for `"a b"`. */
const unquote = (word: string) => (word.startsWith("<") ? word : word.replace(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? ""));

/** The words that the shell gives to the program of a line. */
export const readWords = (line: string): readonly string[] => skipStarters(splitWords(line).map(unquote));

/** Finds the program that a line starts, also behind `bunx`, `uvx`, `npm exec` or `python -m`. */
export const readCall = (line: string): Call => {
  const words = readWords(line);
  const [first = "", second = "", third = ""] = words;

  if (/^(?:bun|npm|pnpm|yarn)$/.test(first) && second === "run") {
    const place = words.findIndex((word, index) => index > 1 && !word.startsWith("-"));

    return { name: words[place] ?? "", args: place < 0 ? [] : words.slice(words[place + 1] === "--" ? place + 2 : place + 1), isScript: true };
  }
  // The tests of Bun have no script, and npm runs only these without `run`.
  if (MANAGERS.test(first) ? /^[\w:-]+$/.test(second) && !second.startsWith("-") && !OWN_COMMANDS.has(second) && !(first === "bun" && second === "test") : first === "npm" && /^(?:test|start|stop|restart)$/.test(second)) {
    return { name: second, args: words.slice(words[2] === "--" ? 3 : 2), isScript: true };
  }
  if (/^(?:python[\d.]*|py)$/.test(first) && second === "-m") return { name: third.replaceAll("_", "-"), args: words.slice(3), isScript: false };

  const [runner] = RUNNERS.exec(words.join(" ")) ?? [];
  let start = runner ? runner.split(" ").length : 0;

  while (runner && words[start]?.startsWith("-")) start += RUNNER_VALUES.test(words[start] ?? "") ? 2 : 1;

  const name = (words[start] ?? "").replace(/(?<=.)@[^/]*$/, "");
  const isPath = name.includes("/") && !name.startsWith("@");

  return { name: isPath ? (name.split("/").at(-1) ?? "").replace(/\.(?:exe|cmd)$/, "") : name, args: words.slice(start + (runner && words[start + 1] === "--" ? 2 : 1)), isScript: false };
};

/** Whether the usage text shows an option without a value. A command can have its own `--version <x.y.z>`. */
const isAlone = (usage: string, option: string) => new RegExp(`(?<![\\w-])${option}(?![\\w-])(?![ =](?:<|[A-Z]+\\b))`).test(usage);

/** Compares a call with the usage text of the command. Returns `null` when one form of the usage fits. A sentence can name a command without what it needs, as in "Run `qml-ota check`". */
export const findCallProblem = (command: Command, args: readonly string[], isMention = false): string | null => {
  if (isMention && args.length === 0) return null;
  // These options stand alone or after a subcommand.
  if (/^(?:--help|-h|--version)$/.test(args.at(-1) ?? "") && isAlone(command.usage, args.at(-1) ?? "") && !args.slice(0, -1).some((arg) => arg === "--" || startsOption(arg))) return null;

  // Brackets show an optional part, as in the usage text itself.
  const plain = args.filter((arg) => !/^(?:\[|\]|\[?\.\.\.\]?)$/.test(arg)).map((arg) => arg.replace(/^\[|\]$/g, ""));
  const found = readForms(command).map((form) => compareForm(form, plain));

  if (found.some(({ problem }) => problem === null)) return null;

  // Only the form of the same subcommand can tell what is wrong with the rest.
  const depth = Math.max(0, ...found.map((form) => form.depth));
  const problems = found.flatMap((form) => (form.depth === depth && form.problem ? [form.problem] : []));

  if (isMention && depth > 0 && !plain.some(startsOption) && problems.some((problem) => problem.startsWith("needs "))) return null;

  return problems.find((problem) => problem.startsWith("has no option")) ?? problems[0] ?? "has no usage line";
};
