import { describe, expect, test } from "bun:test";

import { findCallProblem, readCall, splitCommands } from "../src/usage.js";

const CLOCK = {
  name: "clock",
  usage: `Usage:
  clock make <folder> [--zone <zone>] [--quiet]
  clock user add <name> --role <role> [--force]
  clock user list
  clock stop`,
};

const findProblem = (line: string, isMention = false) => findCallProblem(CLOCK, readCall(line).args, isMention);

describe("a call in an example", () => {
  test.each([
    "clock make app",
    'clock make "my app" --zone "Europe/Paris"',
    "clock make app --zone=UTC --quiet",
    "clock user add Ann --role reader --force",
    "clock user list",
    "clock make <folder> [--quiet]",
    "clock make app --zone=-5",
    "clock make app --zone -",
  ])("%s", (line) => {
    expect(findProblem(line)).toBeNull();
  });

  test.each<[string, string]>([
    ["clock", "needs make"],
    ["clock make", "needs <folder>"],
    ['clock make app "--typo"', "has no option --typo"],
    ["clock make app --zo'ne' UTC --ty\"po\"", "has no option --typo"],
    ["clock make app --zone", "needs a value after --zone"],
    ["clock make app --zone -x", "needs a value after --zone"],
    ["clock make app --zone -5", "needs --zone=-5 for a value that starts with a dash"],
    ["clock make -5", "has no option -5"],
    ['clock make app --zone=""', "needs a value after --zone"],
    ['clock make ""', "needs <folder>"],
    ["clock make app more", "does not know more"],
    ["clock user reset Bob", "does not know reset"],
    ["clock user add Bob", "needs --role"],
    ["clock user add Bob --role reader --force=whoops", "takes no value for --force"],
    ["clock user add Bob --role reader --typo", "has no option --typo"],
    ["clock begin", "does not know begin"],
  ])("%s %s", (line, problem) => {
    expect(findProblem(line)).toBe(problem);
  });
});

test("an option --version with a value hides no other mistake", () => {
  const command = { name: "clock", usage: "Usage: clock publish --version <x.y.z>\n       clock publish --help" };

  expect(findCallProblem(command, ["publish", "--version", "1.0.0", "--typo"])).toBe("has no option --typo");
  expect(findCallProblem(command, ["--typo", "publish", "--version", "1.0.0"])).toBe("has no option --typo");
  expect(findCallProblem(command, ["publish", "--help"])).toBeNull();
});

test("the reader of Python takes a negative number as a value", () => {
  const command = { name: "clock", usage: "usage: clock [-h] [--zone ZONE] hours" };

  expect(findCallProblem(command, ["--zone", "-5", "-2"])).toBeNull();
  expect(findCallProblem(command, ["--zone", "-x", "2"])).toBe("needs a value after --zone");
});

test.each<[readonly string[], string | null, string | null]>([
  // The reader of Node.js takes each word with a dash in front as an option.
  [["-5"], "has no option -5", null],
  [["-.5"], "has no option -.5", null],
  [["-5.5"], "has no option -5.5", null],
  [["-"], null, null],
  [["--", "-5"], null, null],
  [["--", "--zone"], null, null],
  [["--", "--help"], null, null],
  [["2", "--", "-5"], "does not know -5", "does not know -5"],
  [["--zone", "--", "2"], "needs a value after --zone", "needs a value after --zone"],
])("the options and values in %j", (args, node, python) => {
  expect(findCallProblem({ name: "clock", usage: "Usage: clock [--zone <zone>] <hours>" }, args)).toBe(node);
  expect(findCallProblem({ name: "clock", usage: "usage: clock [-h] [--zone ZONE] hours" }, args)).toBe(python);
});

test.each(["clock", "clock make", "clock user add"])("a sentence can name %s", (line) => {
  expect(findProblem(line, true)).toBeNull();
});

test.each([
  "env clock stop",
  "CI=1 clock stop",
  'CI="a b" LEVEL=2 clock stop',
  "env -i CI=1 clock stop",
  "sudo -E clock stop",
  "sudo -u root clock stop",
  "time env CI=1 bunx clock@1.2.0 stop",
  "./bin/clock.exe stop",
  '"clock" stop',
])("finds the program in %s", (line) => {
  const [command = ""] = splitCommands(line);
  const { name, args } = readCall(command);

  expect({ name, args }).toEqual({ name: "clock", args: ["stop"] });
});
