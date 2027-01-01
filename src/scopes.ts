import ts from "typescript";

/**
 * How a part reaches another one.
 * - `own`: a part of the same file, such as `limit`, or `list.count` in QML.
 * - `file`: a name in the file that `file` stands for. Without a name, it is the file itself.
 * - `type`: a member of a QML type, or the type itself when the name is empty.
 * - `member`: a member of a value that only the running program knows.
 */
export type Reference =
  | { readonly kind: "own" | "member"; readonly name: string }
  | { readonly kind: "file"; readonly file: string; readonly name: string }
  | { readonly kind: "type"; readonly type: string; readonly name: string };

/** A name in a script that the script does not declare. `owner` is what stands in front of it, and it is empty for a value without a name. */
export type FreeName = { readonly start: number; readonly name: string; readonly owner?: string; /** The file in `import("./a.js").b`. */ readonly file?: string };

const listBound = (name: ts.BindingName): readonly string[] => (ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((item) => (ts.isOmittedExpression(item) ? [] : listBound(item.name))));

const listStatementNames = (statements: readonly ts.Statement[]) =>
  statements.flatMap((node): readonly string[] => {
    if (ts.isVariableStatement(node)) return node.declarationList.declarations.flatMap(({ name }) => listBound(name));

    return (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name ? [node.name.text] : [];
  });

/** The names that a node gives to what is inside it. The names of the file itself are no such names, because other parts use them. */
const listLocals = (node: ts.Node): readonly string[] => {
  const types = "typeParameters" in node ? ((node.typeParameters as readonly ts.TypeParameterDeclaration[] | undefined) ?? []).map(({ name }) => name.text) : [];

  if (ts.isFunctionLike(node)) return [...types, ...node.parameters.flatMap(({ name }) => listBound(name)), ...(ts.isFunctionExpression(node) && node.name ? [node.name.text] : [])];
  if (ts.isBlock(node)) return listStatementNames(node.statements);
  if (ts.isCaseBlock(node)) return listStatementNames(node.clauses.flatMap(({ statements }) => statements));
  if ((ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) && node.initializer && ts.isVariableDeclarationList(node.initializer)) return node.initializer.declarations.flatMap(({ name }) => listBound(name));
  if (ts.isCatchClause(node) && node.variableDeclaration) return listBound(node.variableDeclaration.name);
  if (ts.isMappedTypeNode(node)) return [node.typeParameter.name.text];
  if (ts.isClassExpression(node) && node.name) return [...types, node.name.text];

  return types;
};

/** Whether an identifier only gives a name to something, such as `a` in `{ a: 1 }`. */
const isNameOnly = (node: ts.Identifier) => {
  const { parent } = node;

  if (ts.isShorthandPropertyAssignment(parent)) return parent.name !== node;
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) !== node;
  if (ts.isBindingElement(parent)) return parent.initializer !== node;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent) || ts.isImportClause(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent) || ts.isNamespaceExport(parent)) return true;

  return "name" in parent && parent.name === node;
};

/** The file of `await import("./a.js")` and `require("./a.js")`. */
const readLoaded = (node: ts.Node): string | undefined => {
  if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)) return readLoaded(node.expression);
  if (!ts.isCallExpression(node) || !(node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) return undefined;

  const [path] = node.arguments;

  return path && ts.isStringLiteralLike(path) ? path.text : undefined;
};

/** Lists the names that a script takes from outside the functions and blocks around them. */
export const listFreeNames = (source: ts.SourceFile): readonly FreeName[] => {
  const found: FreeName[] = [];

  const readOwner = (node: ts.Node, locals: ReadonlySet<string>): Pick<FreeName, "owner" | "file"> => {
    const file = readLoaded(node);

    if (file !== undefined) return { owner: "", file };
    if (ts.isIdentifier(node)) return { owner: locals.has(node.text) ? "" : node.text };
    // In `Parts.Theme.color`, the type `Theme` has the member.
    if (ts.isPropertyAccessExpression(node) && /^\p{Lu}/u.test(node.name.text)) return { owner: node.name.text };

    return { owner: "" };
  };

  const visit = (node: ts.Node, outer: ReadonlySet<string>) => {
    const names = listLocals(node);
    const locals = names.length > 0 ? new Set([...outer, ...names]) : outer;

    if (ts.isExportSpecifier(node) && node.parent.parent.moduleSpecifier) {
      const { text: file } = node.parent.parent.moduleSpecifier as ts.StringLiteral;

      found.push({ start: node.getStart(source), name: (node.propertyName ?? node.name).text, owner: "", file });

      return;
    }
    if (ts.isIdentifier(node) && node.text !== "" && !isNameOnly(node) && !locals.has(node.text)) found.push({ start: node.getStart(source), name: node.text });
    if (ts.isPropertyAccessExpression(node)) found.push({ start: node.name.getStart(source), name: node.name.text, ...readOwner(node.expression, locals) });
    if (ts.isQualifiedName(node)) {
      visit(node.left, locals);
      found.push({ start: node.right.getStart(source), name: node.right.text, ...readOwner(node.left, locals) });

      return;
    }
    // `const { limit } = lib` uses `lib.limit`.
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      const owner = readOwner(node.initializer, locals);

      for (const { name, propertyName = name } of node.name.elements) if (ts.isIdentifier(propertyName)) found.push({ start: propertyName.getStart(source), name: propertyName.text, ...owner });
    }
    if (ts.isImportTypeNode(node) && node.qualifier && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      const first = ts.isIdentifier(node.qualifier) ? node.qualifier : node.qualifier.getFirstToken(source);

      if (first) found.push({ start: first.getStart(source), name: first.getText(source), owner: "", file: node.argument.literal.text });
      node.typeArguments?.forEach((item) => visit(item, locals));

      return;
    }
    ts.forEachChild(node, (child) => visit(child, locals));
  };

  visit(source, new Set());

  return found;
};

/** What a name of a script stands for, such as an import. Without a name, it is the whole file. */
export type Origin = { readonly file: string; readonly name: string };

/** Turns a free name of a script into what it reaches. */
export const createScriptReader = (source: ts.SourceFile, origins: ReadonlyMap<string, Origin>, defaultName: string) => {
  const loaded = new Set<string>();

  const visit = (node: ts.Node) => {
    const file = readLoaded(node);

    if (file !== undefined) loaded.add(file);
    ts.forEachChild(node, visit);
  };

  visit(source);

  return ({ name: text, owner, file }: FreeName): readonly Reference[] => {
    const name = text === "default" ? defaultName : text;

    if (file !== undefined) return [{ kind: "file", file, name }];

    const origin = origins.get(owner ?? text);

    if (owner === undefined) return [origin ? { kind: "file", ...origin } : { kind: "own", name }];
    if (origin?.name === "") return [{ kind: "file", file: origin.file, name }];

    // A file that the script loads while it runs can be behind any value.
    return [{ kind: "member", name }, ...[...loaded].map((path): Reference => ({ kind: "file", file: path, name }))];
  };
};

/** Keeps each reference once. */
export const keepOnce = (references: readonly Reference[]): readonly Reference[] => [...new Map(references.map((item) => [JSON.stringify(item), item])).values()];
