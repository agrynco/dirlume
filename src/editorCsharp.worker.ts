import { Language, Parser, type Node } from "web-tree-sitter";
import runtime from "web-tree-sitter/tree-sitter.wasm?url";
import grammar from "@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm?url";
import type { CodeRequest, CodeResponse, CodeSource } from "./editorAnalysis";

const typeDeclarations = new Set(["class_declaration", "struct_declaration", "interface_declaration",
  "record_declaration", "enum_declaration"]);
const methodDeclarations = new Set(["method_declaration", "constructor_declaration", "local_function_statement"]);
const members = new Set([...methodDeclarations, "property_declaration", "event_declaration", "enum_member_declaration", "variable_declarator"]);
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

function findTargets(root: Node, offset: number, symbols: Declaration[]) {
  const reference = root.namedDescendantForIndex(offset);
  if (reference?.type !== "identifier") return [];
  const name = reference.text;
  const types = new Map<string, Declaration[]>();
  function collect(items: Declaration[]) {
    for (const item of items) {
      if (item.type) types.set(item.name, [...(types.get(item.name) ?? []), item]);
      collect(item.children);
    }
  }
  collect(symbols);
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
  const typeOnly = !receiver && types.has(name) && (
    reference.parent?.childForFieldName("type")?.id === reference.id ||
    (parentType?.childForFieldName("name")?.id === reference.id) ||
    reference.parent?.type === "base_list"
  );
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

let loadedLanguage: Promise<Language> | undefined;

self.onmessage = async ({ data }: MessageEvent<CodeRequest>) => {
  try {
    loadedLanguage ??= Parser.init({ locateFile: () => runtime }).then(() => Language.load(grammar));
    const language = await loadedLanguage;
    const parser = new Parser();
    parser.setLanguage(language);
    const { source, sources, offset, selection } = data;
    const tree = parser.parse(source.text);
    if (!tree) throw new Error("Could not parse C# source.");
    if (selection) {
      const { from, to } = selection;
      const node = walkUp(tree.rootNode.namedDescendantForIndex(from, to), (candidate) =>
        candidate.startIndex < from || candidate.endIndex > to);
      self.postMessage({ symbols: [], targets: [], selection: node ? { from: node.startIndex, to: node.endIndex } : undefined });
      tree.delete();
      parser.delete();
      return;
    }
    const symbols = declarations(source, tree.rootNode);
    let result: CodeResponse = { symbols, targets: [] };
    if (offset !== undefined) {
      for (const file of sources.filter((file) => file.path !== source.path)) {
        const other = parser.parse(file.text);
        if (other) {
          symbols.push(...declarations(file, other.rootNode));
          other.delete();
        }
      }
      result = { symbols: [], targets: findTargets(tree.rootNode, offset, symbols) };
    }
    tree.delete();
    parser.delete();
    self.postMessage(result);
  } catch (error) { self.postMessage({ error: String(error) }); }
};
