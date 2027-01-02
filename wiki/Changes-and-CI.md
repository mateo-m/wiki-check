<!-- also code: .github/workflows/wiki.yml -->

The pages are in the `wiki` folder of your repository, so one pull request has the code and the pages. The GitHub Wiki is a copy of this folder.

1. Change the code, and the pages in `wiki`. Run `wiki-check write` when names, types or defaults changed.
2. Run `wiki-check check`. Read the sections that it lists, and correct them. For a file in the list, look at its change, and at the sections about it.
3. Run `wiki-check accept` with the names of the sections and files that are right now.
4. Commit the code, the pages and `wiki.lock.json`, and open a pull request.
5. When the pull request is on `main`, CI copies the pages to the GitHub Wiki.

Do not edit a page on the website. The next copy replaces it.

The CI of your repository needs these steps:

```yaml
- run: bunx wiki-check check
- run: bunx wiki-check eval
```

`.github/workflows/wiki.yml` puts the pages online, but only when your CI passes for the same commit. For this, `ci.yml` needs `workflow_call:` under `on:`.

```yaml
name: Wiki

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency: wiki

jobs:
  check:
    uses: ./.github/workflows/ci.yml

  publish:
    needs: check
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v7
      - uses: actions/checkout@v7
        with:
          repository: ${{ github.repository }}.wiki
          path: .wiki
      - run: |
          # An old run that someone starts again must not bring old pages back.
          test "$(git ls-remote origin refs/heads/main | cut -f 1)" = "$GITHUB_SHA" || exit 0
          rsync --archive --checksum --delete --exclude=.git wiki/ .wiki/
          cd .wiki
          git add --all --force
          git diff --cached --quiet && exit
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit --message "docs: publish ${GITHUB_SHA::7}"
          git push
```
