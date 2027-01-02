## Commands

<!-- api: wiki-check -->
```text generated
Usage: wiki-check check [--wiki <folder>]
       wiki-check write [--wiki <folder>]
       wiki-check accept [<name> ...] [--wiki <folder>]
       wiki-check map [<name>] [--wiki <folder>]
       wiki-check eval [--wiki <folder>]

check   Compares the pages with the code, runs the examples, and lists the
        sections and files that changed since someone last read them.
write   Writes the names, types, defaults, signatures and usage texts of the
        code into the pages.
accept  Says that you read these sections and files and that the pages are
        right, such as Options#travel, Options for the whole page, or
        src/main.ts. Without a name it accepts everything, and only in a
        project that has no lock yet.
map     Shows which code each section is about and why, or which sections are
        about one name, file or page.
eval    Changes the code, the settings and the pages in memory, one place at
        a time, and fails when nothing notices a change.

--wiki  The folder of the pages in the repository. The default is wiki.
```

The exit code is 1 when a command finds a mistake, or something that you must read.

## check

<!-- code: src/cli.ts -->

Use it in CI.

After the sections and files to read, it can name up to five other sections about code that uses the changed parts, the nearest ones first. Look at them when the change is large. They do not fail the check.

## write

<!-- also code: src/compare.ts -->

It changes the pages and `README.md`. Look at the result with `git diff`, and fill in the empty cells.

## accept

<!-- also code: src/lock.ts -->

It writes `wiki.lock.json` for the sections and files that you name. `wiki-check accept Options` takes the whole page, and the others keep waiting. Without a name, it works only when nothing waits or when there is no lock yet.

When `check` finds mistakes, also in an example, `accept` changes nothing. A file that `check` names, such as `src/main.ts` or `wiki.json`, needs its own name here.

## map

<!-- also code: src/ties.ts -->

Use `wiki-check map Options#travel` to see which parts the section is about, and which name, marker or example is the reason, and `wiki-check map duration` to see which sections are about one part of the code.

## eval

<!-- also code: src/evaluate.ts -->

Run it in CI, and after a change of `wiki.json` or of the markers. [How it works](How-it-works#the-eval) explains it.
