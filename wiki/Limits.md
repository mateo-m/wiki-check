<!-- code: src/ties.ts, src/references.ts, src/evaluate.ts -->

- Plain code does not understand a sentence. wiki-check tells you that the code behind a sentence changed. You decide whether the sentence is still right, and an `accept` without reading hides a mistake.
- A rule that the page says only in words, such as "the name has small letters", has nothing that leads to its code. Name the code in backticks or in a [marker](Pages#markers), or give the section the name of the rule as its title.
- A name in backticks must exist in the code. When it exists, it can still be the wrong one for that sentence. The change of the text asks you to read the section.
- A table without an `api` marker can describe something that your code never declares, such as a file format. Nothing compares its types and values. A change of its text or of the code behind it asks you to read it.
- A table or a signature shows the types of the code. It does not show when a function throws, or what happens later.
- Qt opens each QML example for a moment. A mistake that comes later is found only when it is a name that does not exist.
- In a QML example, a free name such as `total` must exist everywhere except inside a delegate or another `Component`. A member such as `total.missing` is looked up only when `total` is an object of Qt, or when the code runs.
- The value after a type of Qt, such as `Loader.Ready`, is not looked up in a sentence.
- wiki-check follows the names in the code, not the values. When your code makes the name of a property at run time, such as `object[key]`, name the code behind it in a [marker](Pages#markers).
- A command that your code builds from texts at run time is not compared with anything.
- A new version of wiki-check can read the code in another way. Then all sections wait again.
- A sentence can be about the order of the code without a name of it. When only the order changes, `check` names the file and the sections about that file, and you look for the sentence.
- A comment such as `@ts-ignore` in an example turns the check off for that line.
- A change in an installed package can make a page wrong. wiki-check sees only the new version in `package.json`.
- The eval makes small changes in the code that exists, and in a large project only in some of the places. It cannot test how wiki-check reacts to every possible change.
- `wiki.lock.json` is a plain file, so people can change it by hand.
