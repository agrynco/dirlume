import { LanguageDescription } from "@codemirror/language";
import { highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import { languageChoices } from "./syntaxCatalog";
import { syntaxPalette } from "./syntaxPalette";

export type MarkdownCodePart = { text: string; style: string };

const powerShellVariables = tagHighlighter([{ tag: tags.variableName, class: "syntax-property" }]);

export async function highlightMarkdownCode(source: string, fence: string): Promise<MarkdownCodePart[] | null> {
  const name = fence.toLowerCase();
  const language = LanguageDescription.matchLanguageName(languageChoices, name === "pwsh" ? "powershell" : name, false)
    ?? languageChoices.find(({ extensions }) => extensions.includes(name));
  if (!language) return null;
  const { language: support } = await language.load();
  const palette = language.name === "PowerShell" ? [syntaxPalette, powerShellVariables] : syntaxPalette;
  const parts: MarkdownCodePart[] = [];
  highlightCode(source, support.parser.parse(source), palette,
    (text, style) => parts.push({ text, style }), () => parts.push({ text: "\n", style: "" }));
  return parts;
}
