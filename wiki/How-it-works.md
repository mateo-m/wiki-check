<!-- code: none -->

wiki-check does three things. They use the same idea: a section of a page is about certain parts of the code.

## Which code a section is about

<!-- code: src/ties.ts, src/references.ts, src/scopes.ts, src/symbols.ts, src/qml.ts, src/tokens.ts, tools/symbols.py -->

wiki-check splits the code into its parts: functions, types, constants, the members of classes, the properties and functions of QML items, and the values of JSON, YAML and TOML files. Statements outside of these are a part too, with the name of the file. A statement that gives several names, such as `const { a, b } = c` or an `if` with functions in a Python file, is one part. When it cannot read a file, the whole file is one part. It then looks at each section, which is the text between two headings. A section is about these parts:

- The ones that its [markers](Pages#markers) name.
- The ones that it names in backticks, in an example, in a command, or in a link to a file of the repository.
- The ones with the name of its title. A section with the title "The channel" is about a constant `CHANNEL` and a function `isChannel`.
- The ones that have a number of the text, such as `5 seconds` for `5000`.
- The setting that has a full version of the text, such as `5.101.2`. This also finds a setting that `ignore` leaves out.
- The ones that all of these use, when no other section names them. wiki-check looks up where each name comes from, so a parameter or a local variable with the same name does not count. A section that only has a number or a text of a part does not name it.
- The ones that only the title or a marker for a whole file gives to another section, when a part that this section names uses them directly.

`wiki-check map` shows the result. Each part of the repository must belong to a section, also a setting or a workflow. When a new function belongs to none, the check fails and names it. To leave a file or a part out, add it to `ignore` in [the configuration](Configuration#config).

A name that fits more than three places in the code says too little. wiki-check then adds nothing to the section. An everyday word, such as `on`, a text without a letter, such as `/`, and a number below 100 count only for the files that the section names in another way. So does a word such as `width` or `Component.onCompleted`, when the code only gives it a value or has it deep inside another part. A path in a folder that the project does not have is about no file. `wiki-check map` lists the names that it did not use.

## When you must read a section again

<!-- code: src/lock.ts, src/symbols.ts, src/layout.ts -->

`wiki.lock.json` has three kinds of hashes:

- The text of each section, with the pictures in the folder of the pages that it shows.
- Each part of the code that the section is about.
- The rest of each file: its imports, the order of its parts, and what is between them.

Each character of a file is in a part or in the rest, so a change reaches one of them, except the changes in the list below. `check` then fails and names the sections about the changed part, with the file and line of the code. When only the rest changed, it names the file and the sections about it. You read the section, correct it if it is wrong, and say so with `wiki-check accept`. Nothing can do this step for you, because only a reader can tell that a sentence is still right.

The lock names the sections about the changed code. `check` also prints other sections that can use this code through other parts, and you do not have to accept those. This list also has parts that only use the same word. When such a section has a rule of its own about the code, such as a limit, name the code there with a [marker](Pages#markers).

`wiki.json` is in the lock too, because it decides what the check leaves out. A file in `ignore` is not in the lock.

These changes do not count:

- A file in the folder of the pages that is no page, unless a page shows it. Keep your code outside this folder.
- Comments, and the spaces between two pieces of code. A comment that gives an order to a program does count: the first line with `#!`, `@jsx`, `@ts-ignore`, `@__PURE__`, `webpackChunkName`, `/// <reference>` and others like these in a script, and the encoding and the `# /// script` block of a Python file. A comment with a license or a copyright counts too, in each language. In TypeScript and JSON, a line break between two pieces does not count either, except where JavaScript ends a statement there, such as after `return`. In QML it counts, and in Python the indentation counts.
- The version in `package.json` or `pyproject.toml`.
- The files that describe no behavior: the lock files of Bun, npm and uv, `.gitignore`, `.gitattributes`, `.editorconfig`, and Markdown files.

Everything else counts, also when it changes nothing for a user: another kind of quotes, a last comma, a semicolon, a docstring in Python, and each byte of a file that wiki-check cannot read. The line ends of a file count only when `.gitattributes` turns `text` off for it, because Git can change the others. Where a slash could start a pattern or divide, wiki-check keeps the code as it is, with its comments. So a harmless change can ask you to read a section, and that is on purpose.

## What it compares

<!-- code: src/api.ts, src/compare.ts, src/load.ts, src/usage.ts, src/examples.ts -->

These mistakes are errors, and an `accept` does not remove them:

- A table, a signature or a usage text that is not the one of the code. `write` corrects it.
- A public name that no page has.
- A name in backticks that the code does not have.
- A call of your command that its usage text does not allow, such as a wrong subcommand, a missing option, an option without its value, or an option before its subcommand. This also works through a script of `package.json`. wiki-check trusts the usage text, so let a test of your project compare that text with the options that the program reads.
- A link to a page, a section, a file or a line of this repository or its wiki that does not exist. Nothing tries a link to another website.
- An example that does not compile, load or parse.
- A Markdown file outside the folder of the pages. `README.md` and files with a name that GitHub knows, such as `CONTRIBUTING.md`, are allowed.
- The file name of a release with another version than `package.json`.

## The eval

<!-- code: src/evaluate.ts -->

The eval tests most of this on your own project. It can only make the kinds of mistakes below, so a full score does not say that each sentence is right. It makes one change at a time in memory, and asks the same question as `check` after each one. When it has no way to make a mistake at a place, it prints that place, so a full score does not hide it.

- **Code and settings:** it changes a word, a number, a text or an operator, or removes a line, in up to about 600 places. Each change must send you to a section about the part that has this line, or to the file. For a line of an `import`, it can be any part that uses the name.
- **Pages:** it makes up to 400 mistakes in the generated tables, signatures and usage texts, in the names and links, and in the calls of your command. Each mistake must give an error that nobody can accept.
- **Examples:** it puts a name that does not exist into each example in QML, JavaScript and TypeScript. Each one must give an error.

For this project, it prints lines such as:

```text
Code: 573 of 573 changes noticed. A change sends you to 3 of 32 sections in the middle case, and to 9 at most. 1 change named only the file.
Settings: 24 of 24 changes noticed.
Files that count only as a whole: 1 of 1 changes noticed.
Pages: 257 of 257 mistakes in tables, signatures, names, links and commands noticed.
22 other changes left no valid file.
```

When one change sends you to many sections, a section is about too much code. Split it, or add a marker. A change that leaves a file that is not valid proves nothing, so it does not count. wiki-check decides this with its own readers of the code. For QML, they know the mistakes that stop Qt from opening a file, such as an alias of a name that is gone, but Qt itself does not open each changed file. Neither does a change in a part that `wiki.json` leaves out.
