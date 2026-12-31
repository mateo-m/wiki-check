import { tmpdir } from "node:os";

import { type Project, readSources } from "./config.js";
import type { Page } from "./markdown.js";

const PLANTED = 5;

/** A model sometimes answers with an empty list. */
const PLANT_TRIES = 3;

export type Problem = { readonly quote: string; readonly reason: string };

type Plant = { readonly find: string; readonly replace: string; readonly reason: string };

export type Verdict = {
  readonly problems: readonly Problem[];
  /** The mistakes that the eval put in a copy of the page, and that the model did not see there. */
  readonly missed: readonly Plant[];
  readonly planted: number;
};

/** Asks a model, and gives an answer with the shape of the schema. */
export type Ask = (instructions: string, input: string, schema: object) => Promise<unknown>;

const JUDGE = `You compare one page of documentation with the source code that it describes.
List each statement of the page that is wrong for this code: a wrong name, type, value, unit, condition, order, effect, limit, or a feature that the code does not have.
Go through the page sentence by sentence, also through its tables and code examples, and find the code that proves or refutes each statement.
Report only what the given code refutes, or a claim about this code's behaviour that would have to be visible in it and is not there.
Do not report style, missing topics, simplified explanations that are still true, or statements about other software, hosting services, history, tests, devices or licences that this code cannot show.
"quote" is the exact text from the page, one line at most. "reason" names the file and says what the code does. An empty list is a good answer for a correct page.`;

const PLANTER = `You make a test for a reviewer who compares documentation with source code.
Choose ${PLANTED} different statements of the page that the given code proves. Change each into a statement that the code refutes, as if the code had changed and the page had not.
Use different kinds: a value or default, a condition, an effect, an order or a time, a name or a limit. Spread them over the page. Keep each change short and natural, with no hint that it is wrong.
"find" is an exact text of the page that occurs only once in it, and is a part of one line. "replace" is the changed text. "reason" names the file and the code that refutes it.
Never change a statement that the code does not prove, a title, a link, or text about other software.`;

const createSchema = (name: string, fields: readonly string[]) => ({
  type: "object",
  additionalProperties: false,
  required: [name],
  properties: {
    [name]: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: fields,
        properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
      },
    },
  },
});

const PROBLEMS = createSchema("problems", ["quote", "reason"]);

const PLANTS = createSchema("plants", ["find", "replace", "reason"]);

const createInput = (project: Project, name: string, text: string) =>
  [
    `<page name="${name}">\n${text}\n</page>`,
    ...readSources(project, name).map((source) => `<file path="${source.path}">\n${source.text}\n</file>`),
  ].join("\n\n");

const simplify = (text: string) => text.replace(/[`*|\\\s]+/g, " ").trim();

/** Whether the quote is in the line that has the planted mistake, and touches it. */
const isFound = (plant: Plant, page: string, problems: readonly Problem[]) => {
  const line = simplify(page.split("\n").find((text) => text.includes(plant.replace)) ?? "");
  const mistake = simplify(plant.replace);

  return problems.some(({ quote }) => {
    const text = simplify(quote);

    return text !== "" && (text.includes(mistake) || mistake.includes(text) || (line.includes(text) && text.length > line.length / 3));
  });
};

const judge = async (project: Project, name: string, text: string, ask: Ask) =>
  ((await ask(JUDGE, createInput(project, name, text), PROBLEMS)) as { problems: Problem[] }).problems;

const plantMistakes = async (project: Project, page: Page, ask: Ask, triesLeft = PLANT_TRIES): Promise<{ plants: Plant[]; text: string }> => {
  const { plants } = (await ask(PLANTER, createInput(project, page.name, page.text), PLANTS)) as { plants: Plant[] };
  const usable = plants.filter(({ find, replace }) => find !== replace && !find.includes("\n") && page.text.split(find).length === 2);

  if (usable.length === 0 && triesLeft > 1) return plantMistakes(project, page, ask, triesLeft - 1);

  return { plants: usable, text: usable.reduce((text, { find, replace }) => text.replace(find, () => replace), page.text) };
};

/** Looks for wrong statements in a page, and for planted ones in a copy of it. The second part shows that the first can be trusted. */
export const evaluatePage = async (project: Project, page: Page, ask: Ask): Promise<Verdict> => {
  const checkCopy = async () => {
    const { plants, text } = await plantMistakes(project, page, ask);

    if (plants.length === 0) throw new Error(`The model planted no mistake in ${page.name}`);

    const problems = await judge(project, page.name, text, ask);

    return { planted: plants.length, missed: plants.filter((plant) => !isFound(plant, text, problems)) };
  };
  const [problems, copy] = await Promise.all([judge(project, page.name, page.text, ask), checkCopy()]);

  return { problems, ...copy };
};

/** Asks through Claude Code, with the account that is signed in on this computer. */
export const createClaude =
  (model: string): Ask =>
  async (instructions, input, schema) => {
    const run = Bun.spawn(
      [
        ...["claude", "-p", "--model", model, "--output-format", "json", "--json-schema", JSON.stringify(schema)],
        ...["--system-prompt", instructions, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"],
      ],
      // Outside a repository, Claude Code adds no instructions of a project.
      { cwd: tmpdir(), stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" },
    );
    const [output, errors] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);

    try {
      const { structured_output: answer } = JSON.parse(output) as { structured_output?: unknown };

      if (answer) return answer;
    } catch {
      // The text below tells more than the error of the parser.
    }

    throw new Error(`Claude gave no answer:\n${(errors || output).slice(0, 2000)}`);
  };
