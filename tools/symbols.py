"""Lists the named parts of Python files. Reads a JSON list of texts, and prints a JSON list with the parts of each one."""

import ast
import io
import json
import sys


def drop_docstrings(tree):
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            if ast.get_docstring(node, clean=False) is not None:
                node.body = node.body[1:]


def describe(name, nodes, imports):
    words, literals = set(), set()
    for node in (part for top in nodes for part in ast.walk(top)):
        for field in ("id", "attr", "arg", "name"):
            value = getattr(node, field, None)
            if isinstance(value, str):
                words.add(value)
        if isinstance(node, ast.Constant) and not isinstance(node.value, bool) and isinstance(node.value, (str, int, float)):
            literals.add(str(node.value))
    used = sorted(f"{word}<{imports[word]}" for word in words if word in imports)
    text = "\n".join([*(ast.dump(node) for node in nodes), *used])
    first = nodes[0]
    line = min([first.lineno, *(item.lineno for item in getattr(first, "decorator_list", []))])
    return {"name": name, "line": line, "text": text, "words": sorted(words), "literals": sorted(literals)}


def list_symbols(text):
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    drop_docstrings(tree)
    imports, named, rest = {}, [], []
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            source = f"{'.' * getattr(node, 'level', 0)}{getattr(node, 'module', '') or ''}"
            for item in node.names:
                imports[item.asname or item.name.split(".")[0]] = f"{source}:{item.name}"
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            named.append((node.name, [node]))
        elif isinstance(node, ast.ClassDef):
            inner = [item for item in node.body if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]
            node.body = [item for item in node.body if item not in inner]
            named.append((node.name, [node]))
            named.extend((f"{node.name}.{item.name}", [item]) for item in inner)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)) and isinstance(target := getattr(node, "target", None) or node.targets[0], ast.Name):
            named.append((target.id, [node]))
        else:
            rest.append(node)
    counts, symbols = {}, []
    for name, nodes in named:
        counts[name] = counts.get(name, 0) + 1
        symbols.append(describe(name if counts[name] == 1 else f"{name}:{counts[name]}", nodes, imports))
    uses = {part for value in imports.values() for part in value.replace(":", ".").split(".") if part}
    return {"uses": sorted(uses), "symbols": [*([describe("", rest, imports)] if rest else []), *symbols]}


texts = json.load(io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"))
json.dump([list_symbols(text) for text in texts], sys.stdout)
