# wiki-check

Finds the sections of a GitHub Wiki that a change of the code makes wrong.

- **Says which sections to read again.** It knows which functions, properties and settings each section is about. When one of them changes, `check` names the section and the line of the code.
- **Writes the reference parts.** Names, types, defaults, signatures and usage texts come from the code. This works for TypeScript, QML and command-line programs, and for other languages through a small script.
- **Checks what the pages say.** A wrong name, option, link or example is an error.
- **Tests itself on your project.** The eval changes your code and your pages, one place at a time, and fails when nothing notices a change.
- **Is plain code.** It needs no AI model and no account.

[Install it](https://github.com/mateo-m/wiki-check/wiki/Getting-started) in your project, then:

```sh
bunx wiki-check check
```

```text
1 section to read again. See what changed with `git diff 54986e6`. Correct each page that is wrong, then run `wiki-check accept` with these names.

- Your-own-movements#legs
    aim changed (qml/motion.js:117)

1 other section about code that uses these parts: Options#travel
```

## Documentation

<!-- code: none -->

Start with [Getting started](https://github.com/mateo-m/wiki-check/wiki/Getting-started). The rest is in the [wiki](https://github.com/mateo-m/wiki-check/wiki): [how it works](https://github.com/mateo-m/wiki-check/wiki/How-it-works), [the pages](https://github.com/mateo-m/wiki-check/wiki/Pages), [the configuration](https://github.com/mateo-m/wiki-check/wiki/Configuration), [the commands](https://github.com/mateo-m/wiki-check/wiki/Commands), [changes and CI](https://github.com/mateo-m/wiki-check/wiki/Changes-and-CI), and [the limits](https://github.com/mateo-m/wiki-check/wiki/Limits).

## License

[MIT](LICENSE)
