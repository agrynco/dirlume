import { Language, Parser, type Node } from "web-tree-sitter";
import runtime from "web-tree-sitter/tree-sitter.wasm?url";
import grammar from "@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm?url";
import type { CodeNavigation, CodeRequest, CodeResponse, CodeSource, SourceLocation } from "./editorAnalysis";

const typeDeclarations = new Set(["class_declaration", "struct_declaration", "interface_declaration",
  "record_declaration", "enum_declaration"]);
const methodDeclarations = new Set(["method_declaration", "constructor_declaration", "local_function_statement"]);
const members = new Set([...methodDeclarations, "property_declaration", "event_declaration", "enum_member_declaration", "variable_declarator"]);
const lexicalScopes = new Set([...methodDeclarations, "block", "for_statement", "foreach_statement", "catch_clause",
  "using_statement", "lambda_expression", "anonymous_method_expression"]);
type Declaration = { name: string; offset: number; path: string; children: Declaration[];
  scope: string; bases: string[]; type: boolean; abstract: boolean; arity?: number };

const normalizeType = (text: string) => text.replace(/<.*>/u, "").replace(/\?$/u, "").replace(/^global::/u, "");
const typeName = (node: Node | null | undefined) => node ? normalizeType(node.text) : undefined;
const qualify = (scope: string, name: string) => scope ? scope + "." + name : name;
const memberName = (node: Node | null | undefined) => node?.childForFieldName("name")?.text ?? node?.text;
const namedChildren = (node: Node | null | undefined) => node?.namedChildren.filter((child) => child !== null) ?? [];
const walkUp = (node: Node | null, matches: (node: Node) => boolean): Node | null => {
  for (let current = node; current; current = current.parent) if (matches(current)) return current;
  return null;
};

function declarations(source: CodeSource, root: Node) {
  const result: Declaration[] = [];
  function visit(node: Node, items: Declaration[], scope: string, abstractType: boolean) {
    const type = typeDeclarations.has(node.type);
    const name = node.childForFieldName("name");
    const children = namedChildren(node);
    const member = members.has(node.type) && (node.type !== "variable_declarator" ||
      ["field_declaration", "event_field_declaration"].includes(node.parent?.parent?.type ?? ""));
    if ((type || member) && name) {
      const parameters = node.childForFieldName("parameters");
      const declaration: Declaration = { name: name.text, offset: name.startIndex, path: source.path, children: [], scope, type,
        abstract: node.type === "interface_declaration" || children.some((child) => child.type === "modifier" && child.text === "abstract") ||
          abstractType && !node.childForFieldName("body") && !node.childForFieldName("value"),
        bases: namedChildren(children.find((child) => child.type === "base_list")).map((child) => normalizeType(child.text)),
        arity: parameters ? namedChildren(parameters).filter(({ type }) => type === "parameter").length : undefined };
      items.push(declaration);
      for (const child of children) visit(child, declaration.children, type ? qualify(scope, name.text) : scope,
        type ? node.type === "interface_declaration" : false);
    } else {
      const nested = node.type === "namespace_declaration" && name ? qualify(scope, name.text) : scope;
      for (const child of children) visit(child, items, nested, abstractType);
    }
  }
  const scope = namedChildren(root).find((child) => child.type === "file_scoped_namespace_declaration")?.childForFieldName("name")?.text ?? "";
  visit(root, result, scope, false);
  return result;
}

function expressionType(node: Node, reference: Node) {
  if (node.type === "object_creation_expression") return typeName(node.childForFieldName("type"));
  const owner = walkUp(reference, (parent) => typeDeclarations.has(parent.type));
  if (["this", "base"].includes(node.text)) {
    return node.text === "this" ? memberName(owner) : typeName(namedChildren(owner).find((child) => child.type === "base_list")?.namedChild(0));
  }
  if (node.type !== "identifier") return undefined;
  const method = walkUp(reference, (parent) => methodDeclarations.has(parent.type));
  const local = method?.descendantsOfType(["variable_declarator", "parameter"]).filter((candidate) =>
    candidate && memberName(candidate) === node.text && candidate.startIndex < reference.startIndex && (
      !walkUp(candidate, (parent) => parent.type === "block" && parent.endIndex < reference.startIndex)
    )).at(-1);
  const field = namedChildren(owner?.childForFieldName("body")).flatMap((child) =>
    child.type === "field_declaration" ? child.descendantsOfType("variable_declarator") : child.type === "property_declaration" ? [child] : [])
    .find((candidate) => memberName(candidate) === node.text);
  const declaration = local ?? field;
  const type = declaration?.type === "variable_declarator" ? declaration.parent?.childForFieldName("type") : declaration?.childForFieldName("type");
  if (type?.text === "var") return typeName(namedChildren(declaration).find((child) => child.type === "object_creation_expression")?.childForFieldName("type"));
  return typeName(type) ?? node.text;
}

function typeIndex(symbols: Declaration[]) {
  const types = new Map<string, Declaration[]>();
  function collect(items: Declaration[]) {
    for (const item of items) {
      if (item.type) types.set(item.name, [...(types.get(item.name) ?? []), item]);
      collect(item.children);
    }
  }
  collect(symbols);
  return types;
}

function lexicalName(reference: Node) {
  const name = reference.text;
  for (let scope: Node | null = reference.parent; scope; scope = scope.parent) {
    if (typeDeclarations.has(scope.type)) return undefined;
    if (!lexicalScopes.has(scope.type)) continue;
    const candidates = scope.descendantsOfType(["parameter", "variable_declarator"]).filter((item) => {
      if (!item || item.startIndex > reference.startIndex || memberName(item) !== name) return false;
      return walkUp(item.parent, (node) => lexicalScopes.has(node.type))?.id === scope!.id;
    });
    const declaration = candidates.at(-1)?.childForFieldName("name");
    if (declaration) return declaration;
  }
}

function referenceTargets(root: Node, reference: Node, path: string, types: ReturnType<typeof typeIndex>, navigation: CodeNavigation) {
  if (reference.type !== "identifier") return [];
  const name = reference.text;
  function scopedTypes(name: string, scope: string) {
    const candidates = types.get(name.split(".").at(-1) ?? name) ?? [];
    if (name.includes(".")) return candidates.filter((candidate) => qualify(candidate.scope, candidate.name) === name);
    const local = candidates.filter((candidate) => candidate.scope === scope ||
      (candidate.scope && scope.startsWith(candidate.scope + ".")));
    if (local.length) {
      const closest = Math.max(...local.map((candidate) => candidate.scope.length));
      return local.filter((candidate) => candidate.scope.length === closest);
    }
    return candidates;
  }
  const property = walkUp(reference.parent, (node) => node.type === "member_access_expression");
  const receiver = property && property.childForFieldName("name")?.startIndex === reference.startIndex ?
    property.childForFieldName("expression") : null;
  const parentType = walkUp(reference.parent, (node) => typeDeclarations.has(node.type));
  const namespace = walkUp(reference.parent, (node) => node.type === "namespace_declaration") ??
    namedChildren(root).find((node) => node.type === "file_scoped_namespace_declaration");
  const scope = namespace?.childForFieldName("name")?.text ?? "";
  const directType = reference.parent?.childForFieldName("type")?.id === reference.id ||
    parentType?.childForFieldName("name")?.id === reference.id ||
    ["base_list", "type_argument_list", "type_constraint"].includes(reference.parent?.type ?? "");
  const typeOnly = !receiver && types.has(name) && directType;
  if (!receiver && !directType) {
    const local = lexicalName(reference);
    if (local) return [{ path, offset: local.startIndex, label: name }];
  }
  const invocation = walkUp(reference.parent, (node) => node.type === "invocation_expression");
  const argumentCount = invocation?.childForFieldName("function")?.endIndex === (receiver ? property?.endIndex : reference.endIndex)
    ? namedChildren(invocation?.childForFieldName("arguments")).filter(({ type }) => type === "argument").length : undefined;
  const matching = (declaration: Declaration) => declaration.name === name &&
    (argumentCount === undefined || declaration.arity === argumentCount);
  const owner = typeOnly ? name : receiver ? expressionType(receiver, reference) : memberName(parentType);
  const initial = owner ? scopedTypes(owner, scope) : [];
  const identity = (declaration: Declaration) => qualify(declaration.scope, declaration.name);
  function inherits(candidate: Declaration, base: Declaration, seen: Set<string>): boolean {
    if (seen.has(identity(candidate))) return false;
    seen.add(identity(candidate));
    return candidate.bases.some((name) =>
      scopedTypes(name, candidate.scope).some((parent) => identity(parent) === identity(base) || inherits(parent, base, new Set(seen))));
  }
  function definitions(declaration: Declaration, seen: Set<string>): Declaration[] {
    if (typeOnly) return [declaration];
    if (seen.has(identity(declaration))) return [];
    seen.add(identity(declaration));
    const direct = declaration.children.filter(matching);
    return direct.length ? direct : declaration.bases.flatMap((base) =>
      scopedTypes(base, declaration.scope).flatMap((parent) => definitions(parent, new Set(seen))));
  }
  const declared = initial.flatMap((owner) => definitions(owner, new Set()));
  if (navigation !== "implementation") return declared.map(({ path, offset }) => ({ path, offset, label: name }));
  const implementations = declared.filter((item) => !item.abstract);
  for (const base of initial.filter((type) => type.abstract || declared.some((member) => member.abstract))) {
    for (const candidates of types.values()) for (const candidate of candidates) {
      if (!candidate.abstract && inherits(candidate, base, new Set())) {
        implementations.push(...definitions(candidate, new Set()).filter((item) => !item.abstract));
      }
    }
  }
  const result = implementations.length ? implementations : declared.length ? declared : receiver ? [] : scopedTypes(name, scope);
  const unique = new Map(result.map((item) => [item.path + ":" + item.offset, item]));
  return [...unique.values()].map(({ path, offset, name }) => ({ path, offset, label: name }));
}

function findUsages(files: readonly { path: string; root: Node }[], reference: Node, symbol: SourceLocation,
  types: ReturnType<typeof typeIndex>) {
  const targets: SourceLocation[] = [];
  for (const { path, root } of files) {
    for (const candidate of root.descendantsOfType("identifier")) {
      if (!candidate || candidate.text !== reference.text ||
          path === symbol.path && candidate.startIndex === symbol.offset) continue;
      const definitions = referenceTargets(root, candidate, path, types, "definition");
      if (definitions.length === 1 && definitions[0].path === symbol.path && definitions[0].offset === symbol.offset) {
        targets.push({ path, offset: candidate.startIndex, label: candidate.text });
      }
    }
  }
  return targets;
}

let loadedLanguage: Promise<Language> | undefined;

self.onmessage = async ({ data }: MessageEvent<CodeRequest>) => {
  let parser: Parser | undefined;
  const parsed: { path: string; tree: NonNullable<ReturnType<Parser["parse"]>> }[] = [];
  try {
    loadedLanguage ??= Parser.init({ locateFile: () => runtime }).then(() => Language.load(grammar));
    const language = await loadedLanguage;
    parser = new Parser();
    parser.setLanguage(language);
    const { source, sources, offset, selection, navigation = "implementation" } = data;
    const tree = parser.parse(source.text);
    if (!tree) throw new Error("Could not parse C# source.");
    parsed.push({ path: source.path, tree });
    if (selection) {
      const { from, to } = selection;
      const node = walkUp(tree.rootNode.namedDescendantForIndex(from, to), (candidate) =>
        candidate.startIndex < from || candidate.endIndex > to);
      self.postMessage({ symbols: [], targets: [], selection: node ? { from: node.startIndex, to: node.endIndex } : undefined });
      return;
    }
    const symbols = declarations(source, tree.rootNode);
    let result: CodeResponse = { symbols, targets: [] };
    if (offset !== undefined) {
      for (const file of sources.filter((file) => file.path !== source.path)) {
        const other = parser.parse(file.text);
        if (other) {
          symbols.push(...declarations(file, other.rootNode));
          parsed.push({ path: file.path, tree: other });
        }
      }
      const root = tree.rootNode;
      const reference = root.namedDescendantForIndex(offset);
      const types = typeIndex(symbols);
      const definitions = reference ? referenceTargets(root, reference, source.path, types, navigation) : [];
      const targets = navigation === "usages" ? reference && definitions.length === 1
        ? findUsages(parsed.map(({ path, tree }) => ({ path, root: tree.rootNode })), reference, definitions[0], types)
        : [] : definitions;
      result = { symbols: [], targets };
    }
    self.postMessage(result);
  } catch (error) { self.postMessage({ error: String(error) }); }
  finally {
    for (const { tree } of parsed) tree.delete();
    parser?.delete();
  }
};
