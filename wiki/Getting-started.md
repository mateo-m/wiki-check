## Requirements

<!-- code: package.json, src/examples.ts, src/symbols.ts, tools/qmltestrunner.py -->

- [Bun](https://bun.sh) 1.4 or later, and Git.
- For Python files: Python 3.9 or later. Set `WIKI_CHECK_PYTHON` when wiki-check does not find it.
- For QML examples: `qmltestrunner` of Qt 5.15 in `/usr/lib/qt5/bin` or in the folder of the `QT5_BIN` variable. Without it, set `QT5_PYTHON` to a Python that has the `PyQt5` package.

## Install

<!-- code: package.json -->

1. Create the first page of the wiki on the GitHub website. Git cannot do this.
2. Put your pages in the folder `wiki` of the repository, such as `Home.md`. When the wiki already has pages, copy them from a clone of it. Add `.wiki-check-*` to `.gitignore`.
3. Download `wiki-check-0.2.0.tgz` from the [releases](https://github.com/mateo-m/wiki-check/releases) into `vendor/`, and add it:

   ```sh
   bun add --dev ./vendor/wiki-check-0.2.0.tgz
   ```

## The first run

<!-- code: src/cli.ts, src/ties.ts -->

1. Write [`wiki.json`](Configuration) with your `api`, and the folders to `ignore`.
2. Run `bunx wiki-check check`. It lists the public names without a marker, the sections without code, and the names that the code does not have.
3. Add the [markers](Pages#markers), and run `bunx wiki-check write`. Repeat this until only the sections and files to read are left.
4. Read all pages once. Then run `bunx wiki-check accept`, and commit the pages and `wiki.lock.json`.
5. Run `bunx wiki-check eval`. It shows changes that nothing would notice.

After that, a change of the code sends you only to the sections that are about it. See [Changes and CI](Changes-and-CI).
