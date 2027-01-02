<!-- code: src/project.ts -->

`wiki.json` is in the root of your repository:

```json
{
  "api": [
    { "qml": "qml" },
    { "command": ["bun", "src/cli.ts", "--help"], "name": "clock" }
  ],
  "ignore": ["tests", "package.json#devDependencies"],
  "internal": ["Hand.ready"],
  "external": { "Qt": ["Text.font", "Loader.*"] },
  "examples": {
    "folders": { "clock": "qml" }
  }
}
```

An unknown key is an error.

## Config

<!-- api: Config -->
| Field | Type | Meaning |
| --- | --- | --- |
| `api` | `readonly ApiSource[]`, optional | Where the names are that users can use. Each of them needs an `api` marker in a page. |
| `ignore` | `readonly string[]`, optional | Files, folders or patterns that no page has to describe, such as `tests`. `package.json#devDependencies` is a part of a file. A file that a build script of `package.json` names cannot be here, because it decides what your users get. |
| `internal` | `readonly string[]`, optional | Names of the API that users must not use, such as `Hand.ready`. |
| `external` | `Readonly<Record<string, readonly string[]>>`, optional | Names in the pages that come from other software, listed under the name of that software. `Loader.*` stands for all members of `Loader`. |
| `examples` | `Examples`, optional | How to open the examples. |

## ApiSource

<!-- api: ApiSource -->
```ts generated
type ApiSource =
  | { readonly qml: string }
  | { readonly script: string }
  | { readonly exports: string }
  | { readonly command: readonly string[]; readonly name: string }
  | { readonly inventory: readonly string[] };
```

- `qml` is a folder with a `qmldir` file. It gives the properties, signals and functions of each type in it, and those of the types in the same folder that they extend.
- `script` is a JavaScript file for QML. It gives the functions and variables.
- `exports` is a TypeScript file. It gives its exports, and the types that they use.
- `command` prints a usage text, which must contain the word "usage". `name` is what users type.
- `inventory` is a program that prints the API as JSON, for other languages. It prints a list such as `[{ "name": "Clock", "file": "src/clock.rs", "members": [{ "name": "zone", "type": "String", "default": "UTC" }] }]`. In a member, `type`, `default`, `isRequired` and `label` are optional. `label` is the text for the first column.

wiki-check runs the programs in `command` and `inventory`. Only `wiki.json` can name one, never a page.

## Examples

<!-- api: Examples -->
| Field | Type | Meaning |
| --- | --- | --- |
| `header` | `string`, optional | The lines in front of a QML example without imports. The default is `import QtQuick 2.15`. |
| `folders` | `Readonly<Record<string, string>>`, optional | The folders that the QML examples import: the name in the example, and the folder in the repository. |
| `values` | `Readonly<Record<string, string>>`, optional | Values that the QML examples take from the app of the reader: the name, and its value in QML. |
| `standIns` | `string`, optional | A folder with stand-ins for QML modules that your computer does not have. |
| `unchecked` | `readonly string[]`, optional | Languages that nothing checks, such as `cmake`. |
