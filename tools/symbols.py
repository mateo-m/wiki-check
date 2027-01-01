"""Finds the named parts of Python files. Reads a JSON list of texts, and prints a JSON list with the places of the parts of each one."""

import ast
import bisect
import io
import json
import re
import sys
import tokenize

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
ENCODING = re.compile(r"#.*?coding[:=]")


class Places:
    """Turns the places that Python gives into the places that JavaScript counts."""

    def __init__(self, text):
        self.lines = text.split("\n")
        self.starts = [0]
        for line in self.lines:
            self.starts.append(self.starts[-1] + len(line) + 1)
        self.is_plain = text.isascii()
        self.wide = [] if self.is_plain else [place for place, letter in enumerate(text) if ord(letter) > 0xFFFF]

    def count(self, place):
        return place + bisect.bisect_left(self.wide, place)

    def from_bytes(self, line, column):
        """The tree of Python counts the bytes of a line."""
        own = self.lines[line - 1]
        return self.starts[line - 1] + (column if self.is_plain else len(own.encode()[:column].decode()))

    def span(self, node):
        line, column = node.lineno, node.col_offset
        for decorator in getattr(node, "decorator_list", []):
            line = min(line, decorator.lineno)
        return [self.count(self.from_bytes(line, column)), self.count(self.from_bytes(node.end_lineno, node.end_col_offset))]


def create_instruction_check():
    """Tells which comments change the program: the first line for the shell, the encoding, and the packages between `# /// script` and `# ///`."""
    is_open = False

    def check(line, comment):
        nonlocal is_open
        if comment.startswith("# ///"):
            is_open = not is_open and comment != "# ///"
            return True
        return is_open or (line == 1 and comment.startswith("#!")) or (line <= 2 and ENCODING.match(comment) is not None)

    return check


def list_layout(text, places):
    """Lists the comments, the empty lines and the space between two words, and what stands there instead. Only the space at the start of a line means something."""
    found, end, is_start, depth = [], 0, True, 0
    is_instruction = create_instruction_check()
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        name = tokenize.tok_name[token.type]
        line, column = token.start
        start = places.starts[line - 1]
        # Older versions of Python read a text such as f"{a}" as one piece.
        if name.endswith("STRING_END"):
            depth -= 1
        if name == "COMMENT" and is_instruction(line, token.string):
            continue
        if depth == 0:
            if name == "COMMENT" and text[start : start + column].strip():
                found.append([end, start + column + len(token.string), ""])
            elif name == "COMMENT" or (name == "NL" and not places.lines[line - 1].strip()):
                found.append([start, places.starts[line], ""])
            elif name not in ("NL", "INDENT", "DEDENT", "ENDMARKER"):
                if not is_start and not name.endswith("STRING_END"):
                    found.append([end, start + column, "" if name == "NEWLINE" else " "])
                is_start = name == "NEWLINE"
        if name.endswith("STRING_START"):
            depth += 1
        if name not in ("NL", "NEWLINE", "INDENT", "DEDENT", "COMMENT"):
            end = places.starts[token.end[0] - 1] + token.end[1]
    return [[start, stop, new] for start, stop, new in found if stop > start or new]


def keep_same(text, tree, layout, places):
    """Our own idea of what means nothing can be wrong. Python then sees another program, and all the text counts."""
    pieces, position = [], 0
    for start, stop, new in layout:
        pieces += [text[position:start], new]
        position = stop
    try:
        if ast.dump(ast.parse("".join([*pieces, text[position:]]))) != ast.dump(tree):
            return []
    except SyntaxError:
        return []
    return [[places.count(start), places.count(stop), new] for start, stop, new in layout]


def list_docstrings(tree):
    """A program can print its own description. Without that, its words say nothing about the code."""
    if any(isinstance(node, ast.Name) and node.id == "__doc__" for node in ast.walk(tree)):
        return set()
    owners = [node for node in ast.walk(tree) if isinstance(node, (ast.Module, ast.ClassDef, *FUNCTIONS))]
    return {id(node.body[0].value) for node in owners if ast.get_docstring(node, clean=False) is not None}


def list_targets(node):
    if isinstance(node, ast.Assign):
        return node.targets
    return [node.target] if isinstance(node, ast.AnnAssign) else []


def walk(node, skipped):
    yield node
    for child in ast.iter_child_nodes(node):
        if id(child) not in skipped:
            yield from walk(child, skipped)


def list_drafts(text):
    tree = ast.parse(text)
    places = Places(text)
    docstrings = list_docstrings(tree)
    imports, named, rest = {}, [], []
    for node in tree.body:
        targets = list_targets(node)
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            source = f"{'.' * getattr(node, 'level', 0)}{getattr(node, 'module', '') or ''}"
            for item in node.names:
                if item.name == "*":
                    rest.append(node)
                else:
                    imports[item.asname or item.name.split(".")[0]] = (f"{source}:{item.name}", node)
        elif isinstance(node, ast.ClassDef):
            inner = [item for item in node.body if isinstance(item, (*FUNCTIONS, ast.ClassDef))]
            named.append((node.name, [node], {id(item) for item in inner}))
            named.extend((f"{node.name}.{item.name}", [item], set()) for item in inner)
        elif isinstance(node, FUNCTIONS):
            named.append((node.name, [node], set()))
        elif len(targets) == 1 and isinstance(targets[0], ast.Name):
            named.append((targets[0].id, [node], set()))
        else:
            rest.append(node)

    def describe(name, nodes, inner):
        words, literals = set(), set()
        for node in (part for top in nodes for part in walk(top, docstrings | inner)):
            for field in ("id", "attr", "arg", "name"):
                value = getattr(node, field, None)
                if isinstance(value, str):
                    words.add(value)
            if isinstance(node, ast.Constant) and not isinstance(node.value, bool) and isinstance(node.value, (str, int, float)):
                literals.add(str(node.value))
        used = [imports[word][0] for word in sorted(words) if word in imports]
        # `from limits import most as limit` uses `most`, and the code says only `limit`.
        words.update(source.split(":")[1].split(".")[-1] for source in used)
        return {"name": name, "spans": [places.span(node) for node in nodes], "origin": "\0".join(used), "words": sorted(words), "literals": sorted(literals)}

    counts, drafts = {}, []
    if rest:
        drafts.append(describe("", rest, set()))
    for name, nodes, inner in named:
        counts[name] = counts.get(name, 0) + 1
        drafts.append(describe(name if counts[name] == 1 else f"{name}:{counts[name]}", nodes, inner))
    # A name that nothing here uses is there for other files, as in `__init__.py`.
    words = {word for draft in drafts for word in draft["words"]}
    for name, (source, node) in imports.items():
        if name not in words and name not in counts and getattr(node, "module", "") != "__future__":
            drafts.append({"name": name, "spans": [], "origin": source, "words": [source.split(":")[1].split(".")[-1]], "literals": []})
    uses = {part for source, _ in imports.values() for part in source.replace(":", ".").split(".") if part}
    return {"uses": sorted(uses), "drafts": drafts, "layout": keep_same(text, tree, list_layout(text, places), places)}


def read(text):
    try:
        return list_drafts(text)
    except (SyntaxError, ValueError) as error:
        return f"Python {sys.version_info.major}.{sys.version_info.minor} cannot read it: {error}"


texts = json.load(io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"))
json.dump([read(text) for text in texts], sys.stdout)
