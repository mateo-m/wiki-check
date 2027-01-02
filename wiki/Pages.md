<!-- code: none -->

The pages are Markdown files in the folder `wiki` of your repository. Write them as you like. These rules help wiki-check to connect them with the code.

A link to another page has the form of the GitHub Wiki, such as `[Limits](Limits)`. It works in the wiki, and not when you open the file in the repository.

## Markers

<!-- code: src/pages.ts -->

A marker is a comment of HTML, so readers do not see it.

| Marker | Effect |
| --- | --- |
| `<!-- api: Travel -->` | The table or the block of code after it comes from the code. `write` creates it when it is missing. |
| `<!-- code: src/tar.ts, pack -->` | The section is about these files or names, and about nothing else, except a version in its text. `package.json#scripts` is one part of a file. |
| `<!-- also code: src/tar.ts -->` | The section is about these files or names too, together with the ones that it names. |
| `<!-- code: none -->` | The section is not about your code. It can have names of other products. |

A section that names no part of the code needs a marker, so that nobody forgets it.

Put each marker on a line of its own, with an empty line after it, and not in a list, a quote or a sentence. `check` refuses a marker in another place, and a comment that looks like a marker with a mistake in it, such as `<!-- also-code: a -->` or `<!-- cdoe: a -->`. A comment with a more different word is only a comment, and `wiki-check map` shows what a section is about. `none` cannot be together with other names.

## Tables

<!-- code: src/compare.ts -->

An `api` marker needs a name that users can use, such as a type of a module, a function or a command. For a type with members, `write` makes a table:

```markdown
<!-- api: Travel -->
| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `duration` | `int` | `400` | How long the movement takes, in milliseconds. |
```

The first column has the names. The columns with the title Type, Default or Value come from the code too. All other columns are yours, and `write` keeps them. A table needs at least one of them, and the first one must have a text in each row. When the first column has a title such as Property or Signal, all rows must be of that kind. `differs` as a default means that two functions of the code use another value.

You can sort the rows, and you can split one type into several tables with the same marker. A new member goes to the last one.

For a function, a value or a type without members, `write` makes a block with the signature. The word `generated` after the language of the block says that `write` may replace it. A type of QML that only sets what it inherits needs the marker, and nothing after it. For a command, it makes a block with the usage text.

## Names

<!-- code: src/ties.ts -->

Put each name of the code in backticks. A name of other software belongs to `external` in [the configuration](Configuration#config), or in a section with `<!-- code: none -->`. wiki-check knows the names of JavaScript itself.

When only a file in `ignore` declares a name, such as a helper of your tests, the name is a mistake. It is right in a section that also names this file, or on a page with an example that uses it.

Some texts in backticks are no names, such as `*.png`. `wiki-check map` lists the ones that nothing compares. It does the same with a line of a shell example that starts another program.

## Examples

<!-- code: src/examples.ts -->

| Language | Check |
| --- | --- |
| `ts`, `tsx`, `js`, `jsx` | The TypeScript compiler. An example can import your package by its name, and you do not have to build it first. |
| `qml` | Qt 5.15 opens it. An error fails the check, and so does a free name that does not exist, also in a handler or a function that never runs. [The limits](Limits) say what Qt cannot find. A handler knows only the names that its signal gives. In a project with QML files, Qt opens the `js` examples too. A script that a `WorkerScript` runs must come to its end. |
| `json`, `jsonc`, `yaml`, `toml`, `python` | A parser. |
| `sh` and other shells | The calls of your command and of the scripts in `package.json` are compared with the code. Nothing runs. In a sentence, a subcommand can stand without the options that it needs. |
| `text` | None. |

Any other language must be in `unchecked` in [the configuration](Configuration#examples).

A TypeScript example without imports goes on where the last example with imports on the same page ends. When an example is a file, put its name in backticks in the line above it, such as `request.js`. Examples with a name can use each other.
