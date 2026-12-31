"""Lists the named parts of Python files. Reads a JSON list of texts, and prints a JSON list with the parts of each one."""

import ast
import io
import json
import sys

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)


def drop_docstrings(tree):
    # A program can print its own description.
    if any(isinstance(node, ast.Name) and node.id == "__doc__" for node in ast.walk(tree)):
        return
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, *FUNCTIONS)):
            if ast.get_docstring(node, clean=False) is not None:
                node.body = node.body[1:]


def describe(name, nodes, imports, order=()):
    words, literals = set(), set()
    for node in (part for top in nodes for part in ast.walk(top)):
        for field in ("id", "attr", "arg", "name"):
            value = getattr(node, field, None)
            if isinstance(value, str):
                words.add(value)
        if isinstance(node, ast.Constant) and not isinstance(node.value, bool) and isinstance(node.value, (str, int, float)):
            literals.add(str(node.value))
    used = sorted(f"{word}<{imports[word]}" for word in words if word in imports)
    text = "\n".join([*(ast.dump(node) for node in nodes), *used, *order])
    line = min([node.lineno for node in nodes] + [item.lineno for node in nodes for item in getattr(node, "decorator_list", [])] or [1])
    last = max([node.end_lineno for node in nodes] or [1])
    return {"name": name, "line": line, "lastLine": last, "text": text, "words": sorted(words), "literals": sorted(literals)}


def runs_on_load(node):
    """Tells whether the place of a part in the file matters, because it calls something when the file loads."""
    if isinstance(node, (*FUNCTIONS, ast.Lambda)):
        return bool(getattr(node, "decorator_list", None))
    return isinstance(node, (ast.Call, ast.Await)) or any(runs_on_load(child) for child in ast.iter_child_nodes(node))


def list_targets(node):
    if isinstance(node, ast.Assign):
        return node.targets
    return [node.target] if isinstance(node, ast.AnnAssign) else []


def list_symbols(text):
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    drop_docstrings(tree)
    imports, named, rest, order = {}, [], [], []
    for node in tree.body:
        targets = list_targets(node)
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            source = f"{'.' * getattr(node, 'level', 0)}{getattr(node, 'module', '') or ''}"
            for item in node.names:
                if item.name == "*":
                    rest.append(node)
                    order.append(ast.dump(node))
                else:
                    imports[item.asname or item.name.split(".")[0]] = f"{source}:{item.name}"
            continue
        if isinstance(node, FUNCTIONS):
            name = node.name
            named.append((name, [node], ()))
        elif isinstance(node, ast.ClassDef):
            name = node.name
            inner = [item for item in node.body if isinstance(item, (*FUNCTIONS, ast.ClassDef))]
            runs = runs_on_load(node)
            node.body = [item for item in node.body if item not in inner]
            named.append((name, [node], [item.name for item in inner if runs_on_load(item)] if runs else ()))
            named.extend((f"{name}.{item.name}", [item], ()) for item in inner)
            if runs:
                order.append(name)
            continue
        elif len(targets) == 1 and isinstance(targets[0], ast.Name):
            name = targets[0].id
            named.append((name, [node], ()))
        else:
            rest.append(node)
            order.append(ast.dump(node))
            continue
        if runs_on_load(node):
            order.append(name)
    counts, symbols = {}, []
    for name, nodes, inner in named:
        counts[name] = counts.get(name, 0) + 1
        symbols.append(describe(name if counts[name] == 1 else f"{name}:{counts[name]}", nodes, imports, inner))
    words = {word for symbol in symbols for word in symbol["words"]} | {part.id for node in rest for part in ast.walk(node) if isinstance(part, ast.Name)}
    loads = [*(order if len(order) > 1 else []), *sorted(f"{name}<{source}" for name, source in imports.items() if name not in words)]
    uses = {part for value in imports.values() for part in value.replace(":", ".").split(".") if part}
    return {"uses": sorted(uses), "symbols": [*([describe("", rest, imports, loads)] if rest or loads else []), *symbols]}


texts = json.load(io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"))
json.dump([list_symbols(text) for text in texts], sys.stdout)
