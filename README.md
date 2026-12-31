# wiki-check

Keeps the GitHub Wiki of a repository equal to its code.

- **Compares the pages with the code.** It finds the names, types and defaults that a page misses or gets wrong, for TypeScript, QML and commands.
- **Tries the examples.** Each TypeScript, JavaScript, QML and JSON example must compile, load or parse.
- **Tests itself on your pages.** The eval changes each public name, type and default, and spoils each name, link and example. It fails when a mistake goes unnoticed.
- **Fails CI when a page is out of date.** A lock file remembers what was checked.
- **Needs no AI model.** All of this is plain code. If you want a second reader, `--model` also lets Claude look for wrong sentences.

[Install it](https://github.com/mateo-m/wiki-check/wiki/Getting-started) in your project, then:

```sh
bunx wiki-check eval
```

## Documentation

Start with [Getting started](https://github.com/mateo-m/wiki-check/wiki/Getting-started). The rest is in the [wiki](https://github.com/mateo-m/wiki-check/wiki): [the configuration](https://github.com/mateo-m/wiki-check/wiki/Configuration), [the commands](https://github.com/mateo-m/wiki-check/wiki/Commands), [changes and CI](https://github.com/mateo-m/wiki-check/wiki/Changes-and-CI), and [the limits](https://github.com/mateo-m/wiki-check/wiki/Limits).

## License

[MIT](LICENSE)
