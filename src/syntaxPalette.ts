import { HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

const syntaxPalette = HighlightStyle.define([
  { tag: [tags.comment, tags.docComment], class: "syntax-comment" },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.modifier], class: "syntax-keyword" },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue, tags.regexp, tags.escape], class: "syntax-string" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: "syntax-number" },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.heading], class: "syntax-type" },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName), tags.standard(tags.variableName)], class: "syntax-property" },
  { tag: tags.className, class: "syntax-type identifier-class" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: "syntax-property identifier-function" },
  { tag: tags.definition(tags.propertyName), class: "syntax-property identifier-property" },
  { tag: tags.local(tags.variableName), class: "identifier-local" },
  { tag: tags.constant(tags.variableName), class: "identifier-constant" },
  { tag: tags.invalid, class: "syntax-invalid" },
]);

const basePalette = [syntaxPalette];
const shellPalette = [...basePalette, HighlightStyle.define([{ tag: tags.variableName, class: "syntax-property" }])];

export function sourceSyntaxPalette(language: string) {
  return language === "Shell" || language === "PowerShell" ? shellPalette : basePalette;
}
