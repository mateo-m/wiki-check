# wiki-check

Keeps the GitHub Wiki of a repository equal to its code.

It has three parts:

- **A comparison with the code.** It reads the public names from the code, with their types and defaults, and finds what the pages miss or get wrong. It also checks the links and tries the examples.
- **An eval.** A model compares each page with the source files and lists the wrong statements. The same model also gets a copy of the page with five planted mistakes. The page passes only when the model finds all of them and nothing is wrong in the real page.
- **A lock.** `wiki.lock.json` has the commit of the wiki and a hash of each page together with its source files. When one of them changes, the check fails until the eval passes again. CI thus needs no model and no key.

## Requirements

- [Bun](https://bun.sh) 1.4 or later, and Git.
- [Claude Code](https://code.claude.com) with an account, only for the eval.
- For QML examples: `qmltestrunner` of Qt 5.15 in `/usr/lib/qt5/bin` or in the folder of the `QT5_BIN` variable. Without it, set `QT5_PYTHON` to a Python that has the `PyQt5` package.

## Install

1. Create the first page of the wiki on the GitHub website. Git cannot do this.
2. Clone the wiki inside the repository, and add `.wiki/` and `.wiki-examples/` to `.gitignore`:

   ```sh
   git clone git@github.com:<owner>/<repository>.wiki.git .wiki
   ```

3. Download `wiki-check-0.1.0.tgz` from the release into `vendor/`, and add it:

   ```sh
   bun add --dev ./vendor/wiki-check-0.1.0.tgz
   ```

4. Write `wiki.json`.

## wiki.json

```json
{
  "pages": {
    "README": ["src/*", "package.json"],
    "Home": ["README.md"],
    "Options": ["qml/*"]
  },
  "code": ["src/*", "qml/*"],
  "surface": [
    { "qml": "qml" },
    { "script": "qml/motion.js" },
    { "exports": "src/index.ts" },
    { "command": ["bun", "src/cli.ts"], "title": "The command" }
  ],
  "internal": ["Travel.ready"],
  "inherited": ["Travel.running"],
  "qml": {
    "header": "import QtQuick 2.15",
    "folders": { "torph": "qml" },
    "standIns": "tests/stand-ins"
  }
}
```

| Field | Meaning |
| --- | --- |
| `pages` | The files that each page describes, as patterns. The eval reads these files, and a change in one of them asks for a new eval of the page. |
| `code` | Patterns of files. Each file must be in at least one page. |
| `surface` | Where the public names are. See the next table. |
| `internal` | Public names that users must not use. The pages do not need them. |
| `inherited` | Members in the pages that come from a type of Qt. |
| `qml` | How to open the QML examples: the lines in front of an example without imports, the folders that the examples import, and an optional folder with stand-ins for modules that your computer does not have. |

| Surface | What it reads |
| --- | --- |
| `{ "qml": folder }` | The types in `qmldir`, with the properties, signals and functions of each root item. |
| `{ "script": file }` | The functions and variables of a JavaScript file for QML. |
| `{ "exports": file }` | The exports of a TypeScript file, with the fields of the object parameters. |
| `{ "command": [...], "title": title }` | The options in the usage text that this command prints. |
| `{ "inventory": [...] }` | The JSON that this command prints: a list of `{ name, title, members }`. For other languages. |

## How to write the pages

- Give each type, function and command a section with its name as the title.
- Put its members in a table. The first column has the title Property, Field, Option, Method, Member, Signal or Name. The columns `Type` and `Default` must be equal to the code, when they have a value in backticks.
- Write "read-only" in the row of a property that cannot be set, and "optional" in the row of an optional field.
- When an example is a file, put its name in backticks in the line above it. Examples with a name can use each other.

## Commands

| Command | Effect |
| --- | --- |
| `wiki-check code` | Compares the pages with the code, and tries the examples. |
| `wiki-check check` | Does the same, and checks the lock. Use it in CI. |
| `wiki-check eval` | Does what `code` does, then runs the eval for the pages that changed and writes `wiki.lock.json`. |

| Option | Effect |
| --- | --- |
| `--wiki <folder>` | The clone of the wiki. The default is `.wiki`. |
| `--model <name>` | The model of the eval. The default is `opus`. |
| `--all` | Evaluates every page. |

A TypeScript example that imports your own package needs its build output, so build first.

## Change the code and the wiki together

1. Change the code, and the pages in `.wiki`. Commit the pages.
2. Run `wiki-check eval`, and commit `wiki.lock.json` with the code.
3. Push the wiki commit to a branch with the name of your branch. Readers do not see it yet.
4. When the code is on `main`, CI moves the wiki to that commit.

The CI of your repository needs these steps after the build. They check a pull request against its own wiki commit:

```yaml
- id: lock
  run: echo "wiki=$(jq -r .wiki wiki.lock.json)" >> "$GITHUB_OUTPUT"
- uses: actions/checkout@v6
  with:
    repository: ${{ github.repository }}.wiki
    ref: ${{ steps.lock.outputs.wiki }}
    path: .wiki
- run: bun run wiki-check check
```

`.github/workflows/wiki.yml` in your repository does the last step, and also finds edits on the website:

```yaml
name: Wiki
on:
  push:
    branches: [main]
  gollum:
permissions:
  contents: write
concurrency: wiki
jobs:
  publish:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v6
      - uses: actions/checkout@v6
        with:
          repository: ${{ github.repository }}.wiki
          path: .wiki
          fetch-depth: 0
      - run: |
          tested=$(jq -r .wiki wiki.lock.json)
          if ! git -C .wiki merge-base --is-ancestor HEAD "$tested"; then
            echo "::error::The wiki has edits that no eval has checked. Pull them into .wiki, run wiki-check eval, and commit wiki.lock.json."
            exit 1
          fi
          git -C .wiki push origin "$tested:refs/heads/$(git -C .wiki branch --show-current)"
```

## Limits

- A model can miss a mistake. The planted ones show that it reads the page well, and do not prove that it finds everything.
- The comparison needs the tables above. It does not understand a name that is only in a sentence without backticks.
- `wiki.lock.json` is a plain file. Someone who changes it by hand can skip the eval.

## Development

```sh
bun install
bun run typecheck
bun run test
bun run build && bun pm pack
```

A tag `v<version>` makes a release.

## License

All rights reserved.
