<!-- also code: package.json, tsconfig.json, tsconfig.build.json, .github/workflows/ci.yml, .github/workflows/release.yml -->

```sh
bun install
bun run typecheck
bun run test
bun run build && bun pm pack
```

The tests need Qt 5.15 and Python, as in [Getting started](Getting-started#requirements).

A tag `v<version>` makes a release. The version must be the one in `package.json`.

## This wiki

wiki-check also keeps these pages equal to its own code:

1. Change the code, and the pages in `wiki`.
2. Run `bun run wiki check`. It lists the sections to read again. Then run `bun run wiki accept` with the names of the sections and files that are right.
3. Commit the code, the pages and `wiki.lock.json` together. On `main`, the Wiki workflow puts the checked pages online.
