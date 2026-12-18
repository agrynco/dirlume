export const identifierColors = {
  "identifier-class": "Classes",
  "identifier-interface": "Interfaces and traits",
  "identifier-struct": "Structs",
  "identifier-enum": "Enums",
  "identifier-record": "Records",
  "identifier-delegate": "Delegates",
  "identifier-generic-class": "Generic class arguments",
  "identifier-generic-interface": "Generic interface arguments",
  "identifier-type-parameter": "Generic type parameters",
  "identifier-enum-member": "Enum members",
  "identifier-function": "Methods and functions",
  "identifier-property": "Properties",
  "identifier-field": "Fields",
  "identifier-parameter": "Parameters",
  "identifier-local": "Local variables",
  "identifier-constant": "Named constants",
} as const;

export type IdentifierStyle = keyof typeof identifierColors;
export type IdentifierRole = IdentifierStyle extends `identifier-${infer Role}` ? Role : never;
export type IdentifierSpan = { from: number; to: number; style: IdentifierStyle };

export const identifierGrammars = {
  "C#": "csharp", TypeScript: "typescript", TSX: "tsx", JavaScript: "javascript", JSX: "javascript",
  Python: "python", Rust: "rust", Shell: "bash",
} as const;
export const hasIdentifierParser = (language: string): language is keyof typeof identifierGrammars =>
  Object.hasOwn(identifierGrammars, language);
