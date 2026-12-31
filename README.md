# wiki-check

Keeps the GitHub Wiki of a repository equal to its code.

- **Compares the pages with the code.** It finds the names, types and defaults that a page misses or gets wrong, for TypeScript, QML and commands.
- **Tries the examples.** Each TypeScript, JavaScript, QML and JSON example must compile, load or parse.
- **Asks a model to find wrong statements.** The model must also find five planted mistakes, so you know that it read the page.
- **Fails CI when a page is out of date.** A lock file remembers what was checked. CI needs no model and no key.

[Install it](https://github.com/mateo-m/wiki-check/wiki/Getting-started) in your project, then:

```sh
bunx wiki-check eval
```

## Documentation

Start with [Getting started](https://github.com/mateo-m/wiki-check/wiki/Getting-started). The rest is in the [wiki](https://github.com/mateo-m/wiki-check/wiki): [the configuration](https://github.com/mateo-m/wiki-check/wiki/Configuration), [the commands](https://github.com/mateo-m/wiki-check/wiki/Commands), [changes and CI](https://github.com/mateo-m/wiki-check/wiki/Changes-and-CI), and [the limits](https://github.com/mateo-m/wiki-check/wiki/Limits).

## License

[MIT](LICENSE)
