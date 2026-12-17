import { Language, Parser, type Node } from "web-tree-sitter";
import runtime from "web-tree-sitter/tree-sitter.wasm?url";
import { hasIdentifierParser, identifierGrammars, type IdentifierRole, type IdentifierSpan } from "./identifierRoles";

const available = {
  csharp: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm?url"),
  typescript: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-typescript.wasm?url"),
  tsx: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-tsx.wasm?url"),
  javascript: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-javascript.wasm?url"),
  python: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-python.wasm?url"),
  rust: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-rust.wasm?url"),
  bash: () => import("@vscode/tree-sitter-wasm/wasm/tree-sitter-bash.wasm?url"),
};
type Grammar = keyof typeof available;

const parsedLanguages = new Map<Grammar, Promise<Language>>();
let initialized: Promise<void> | undefined;

const typeRoles: Record<string, IdentifierRole> = {
  class_declaration: "class", class_definition: "class", abstract_class_declaration: "class",
  interface_declaration: "interface", trait_item: "interface", struct_declaration: "struct", struct_item: "struct",
  enum_declaration: "enum", enum_item: "enum", record_declaration: "record", delegate_declaration: "delegate",
};
const functionNodes = new Set(["method_declaration", "method_definition", "method_signature", "function_declaration",
  "function_definition", "function_item", "function_signature_item", "local_function_statement", "generator_function_declaration"]);
const methodScopes = new Set([...functionNodes, "constructor_declaration", "arrow_function", "lambda_expression",
  "anonymous_method_expression", "lambda", "function_expression"]);
const blockNodes = new Set(["statement_block", "block", "for_statement", "foreach_statement", "catch_clause", "switch_section"]);
const names = new Set(["identifier", "type_identifier", "property_identifier", "field_identifier", "private_property_identifier", "variable_name", "word"]);
const typeReferenceParents = new Set(["base_list", "type_arguments", "type_argument_list", "type_annotation", "type", "super_interfaces", "extends_clause"]);
const typeBindings = new Set<IdentifierRole>(["type-parameter", ...Object.values(typeRoles)]);

interface Binding {
  role: IdentifierRole;
  declared: number;
  annotation?: string;
  members?: Scope;
}
interface Scope {
  parent?: Scope;
  kind: "file" | "namespace" | "type" | "function" | "block";
  bindings: Map<string, Binding>;
}

const field = (node: Node | null | undefined, name: string) => node?.childForFieldName(name) ?? undefined;
const nameOf = (node: Node) => field(node, "name");
const matches = (left: Node | undefined, right: Node) => left?.id === right.id;
const prefix = (node: Node, name: Node, source: string) => source.slice(node.startIndex, name.startIndex);

function isTypeArgument(node: Node) {
  let parent = node.parent;
  while (parent && ["nullable_type", "array_type", "generic_name", "qualified_name", "tuple_element", "tuple_type"].includes(parent.type)) {
    parent = parent.parent;
  }
  return parent?.type === "type_argument_list";
}

function annotationType(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  if (names.has(node.type)) return node.text;
  return annotationType(field(node, "name") ?? field(node, "type") ?? node.namedChild(0) ?? undefined);
}

function nearest(scope: Scope, kind: Scope["kind"]): Scope | undefined {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (current.kind === kind) return current;
  }
}

function resolve(scope: Scope, name: string, offset: number, onlyTypes = false): Binding | undefined {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const found = current.bindings.get(name);
    if (found && (!onlyTypes || typeBindings.has(found.role)) &&
        (found.role !== "local" || found.declared < offset)) return found;
  }
}

function nodeRole(node: Node, grammar: Grammar, source: string): { name: Node; role: IdentifierRole; annotation?: string } | undefined {
  const type = node.type;
  const name = nameOf(node);
  const parent = node.parent;
  if (name && typeRoles[type]) return { name, role: typeRoles[type] };
  if (name && functionNodes.has(type)) return { name,
    role: type === "method_definition" && /^(?:\s*(?:static|public|private|protected)\s+)*\s*(?:get|set)\s+$/u.test(prefix(node, name, source)) ? "property" : "function" };
  if (type === "enum_body" || type === "parameters" || type === "formal_parameters") return undefined;
  if (type === "parameter" || type === "required_parameter" || type === "optional_parameter" || type === "typed_parameter" ||
      type === "default_parameter" || type === "typed_default_parameter") {
    const parameter = field(node, "pattern") ?? name ?? node.namedChild(0);
    if (parameter && names.has(parameter.type)) return { name: parameter, role: "parameter", annotation: annotationType(field(node, "type")) };
  }
  if (name && type === "type_parameter") return { name, role: "type-parameter" };
  if (name && ["enum_member_declaration", "enum_variant", "enum_assignment"].includes(type)) return { name, role: "enum-member" };
  if (name && ["property_declaration", "property_signature"].includes(type)) return { name, role: "property", annotation: annotationType(field(node, "type")) };
  if (name && ["field_declaration", "public_field_definition", "field_definition"].includes(type)) return { name, role: "field", annotation: annotationType(field(node, "type")) };
  if (name && type === "const_item") return { name, role: "constant" };
  if (type === "let_declaration" || type === "variable_declarator" || type === "variable_assignment") {
    const binding = field(node, "pattern") ?? name;
    if (!binding || !names.has(binding.type)) return undefined;
    const owner = grammar === "csharp" ? parent?.parent : parent;
    const declaration = owner ? prefix(owner, binding, source) : "";
    const value = field(node, "value");
    if (value && ["arrow_function", "function_expression", "generator_function"].includes(value.type)) return { name: binding, role: "function" };
    const constant = grammar === "bash" ? /^\s*readonly\b/u.test(declaration) :
      grammar === "csharp" ? Boolean(owner?.namedChildren.some((child) => child?.type === "modifier" && child.text === "const")) :
        /^(?:\s*const\s+)/u.test(declaration);
    return { name: binding, role: constant ? "constant" : owner?.type === "field_declaration" ? "field" : "local",
      annotation: annotationType(field(node, "type") ?? field(parent, "type")) };
  }
  if (grammar === "python" && (type === "assignment" || type === "for_statement")) {
    const name = field(node, "left");
    if (name?.type === "identifier") return { name, role: /^[A-Z][A-Z\d_]+$/.test(name.text) ? "constant" : "local" };
    const attribute = field(name, "attribute");
    if (attribute && field(name, "object")?.text === "self") return { name: attribute, role: "field" };
  }
  if (names.has(type) && (parent?.type === "parameters" || parent?.type === "formal_parameters")) return { name: node, role: "parameter" };
  if (type === "property_identifier" && parent?.type === "enum_body") return { name: node, role: "enum-member" };
  if (type === "field_identifier" && parent?.type === "field_initializer") return { name: node, role: "field" };
}

function spans(root: Node, grammar: Grammar, source: string): IdentifierSpan[] {
  const declarations = new Map<number, IdentifierSpan>();
  const references: { node: Node; scope: Scope }[] = [];

  function visit(node: Node, parent: Scope) {
    const type = typeRoles[node.type];
    const declaration = nodeRole(node, grammar, source);
    const kind = type ? "type" : node.type === "namespace_declaration" ? "namespace" : methodScopes.has(node.type) ? "function" :
      grammar !== "python" && grammar !== "bash" && blockNodes.has(node.type) ? "block" : undefined;
    const scope: Scope = kind ? { parent, kind, bindings: new Map() } : parent;
    if (declaration) {
      const { name, role, annotation } = declaration;
      declarations.set(name.startIndex, { from: name.startIndex, to: name.endIndex, style: `identifier-${role}` });
      const owner = role === "field" ? nearest(parent, "type") ?? parent : parent;
      if (!owner.bindings.has(name.text)) owner.bindings.set(name.text,
        { role, declared: name.startIndex, annotation, members: type ? scope : undefined });
    }
    if (names.has(node.type)) references.push({ node, scope });
    for (const child of node.namedChildren) if (child) visit(child, scope);
  }

  visit(root, { kind: "file", bindings: new Map() });
  for (const { node, scope } of references) {
    if (declarations.has(node.startIndex)) continue;
    const parent = node.parent;
    if (!parent || node.type === "word" && parent.type !== "command_name") continue;
    if (parent.type === "namespace_declaration" || parent.type === "file_scoped_namespace_declaration" || parent.type === "using_directive") continue;
    const object = field(parent, "expression") ?? field(parent, "object") ??
      (parent.type === "field_expression" ? field(parent, "value") : undefined) ??
      (parent.type === "scoped_identifier" ? field(parent, "path") : undefined);
    const member = object && ["name", "property", "attribute", "field"].some((part) => matches(field(parent, part), node));
    const typeOnly = node.type === "type_identifier" || typeReferenceParents.has(parent.type) || matches(field(parent, "type"), node) ||
      matches(field(parent, "returns"), node) || matches(field(parent, "constructor"), node);
    let binding: Binding | undefined;
    if (member && object) {
      if (object.text === "this" || object.text === "self") binding = nearest(scope, "type")?.bindings.get(node.text);
      else {
        const target = resolve(scope, object.text, object.startIndex);
        const annotated = target?.annotation && resolve(scope, target.annotation, object.startIndex, true);
        binding = (annotated || target)?.members?.bindings.get(node.text);
      }
    } else if (!["property_identifier", "field_identifier", "private_property_identifier"].includes(node.type)) {
      binding = resolve(scope, node.text, node.startIndex, typeOnly);
    }
    const shellExpansion = grammar === "bash" && node.type === "variable_name" && parent.type === "simple_expansion";
    const role = binding?.role ?? (shellExpansion && /^\d+$/u.test(node.text) ? "parameter" : undefined);
    // Only resolved C# type arguments qualify. A name prefix or a less-than operator is insufficient.
    const argument = grammar === "csharp" && (role === "class" || role === "interface") &&
      isTypeArgument(node);
    if (role) declarations.set(node.startIndex, {
      from: shellExpansion ? parent.startIndex : node.startIndex, to: node.endIndex,
      style: argument ? (role === "class" ? "identifier-generic-class" : "identifier-generic-interface") : `identifier-${role}`,
    });
  }
  return [...declarations.values()].sort((left, right) => left.from - right.from);
}

export async function classifyIdentifiers(source: string, language: string): Promise<IdentifierSpan[]> {
  if (!hasIdentifierParser(language) || !source || source.length > 2 * 1024 * 1024) return [];
  const grammar = identifierGrammars[language];
  let loaded = parsedLanguages.get(grammar);
  if (!loaded) {
    initialized ??= Parser.init({ locateFile: () => runtime });
    loaded = initialized.then(available[grammar]).then(({ default: url }) => Language.load(url));
    parsedLanguages.set(grammar, loaded);
  }
  const selected = await loaded;
  const parser = new Parser();
  try {
    parser.setLanguage(selected);
    const tree = parser.parse(source);
    try { return tree ? spans(tree.rootNode, grammar, source) : []; }
    finally { tree?.delete(); }
  } finally { parser.delete(); }
}
