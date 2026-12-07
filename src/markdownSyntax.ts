import { LanguageDescription } from "@codemirror/language";
import { tagHighlighter, tags } from "@lezer/highlight";
import { languageChoices } from "./syntaxCatalog";
import { syntaxPalette } from "./syntaxPalette";
import { requestIdentifierSpans, sourceHighlight } from "./sourceHighlight";

export type MarkdownCodePart = { text: string; style: string };

const powerShellVariables = tagHighlighter([{ tag: tags.variableName, class: "syntax-property" }]);

export async function highlightMarkdownCode(source: string, fence: string): Promise<MarkdownCodePart[] | null> {
  const name = fence.toLowerCase();
  const language = LanguageDescription.matchLanguageName(languageChoices, name === "pwsh" ? "powershell" : name, false)
    ?? languageChoices.find(({ extensions }) => extensions.includes(name));
  if (!language) return null;
  const [{ language: support }, identifiers] = await Promise.all([language.load(), requestIdentifierSpans(source, language.name).catch(() => [])]);
  const palette = language.name === "PowerShell" || language.name === "Shell" ? [syntaxPalette, powerShellVariables] : syntaxPalette;
  const parts: MarkdownCodePart[] = [];
  let offset = 0;
  for (const { from, to, style } of sourceHighlight(support.parser.parse(source), identifiers, palette)) {
    if (from > offset) parts.push({ text: source.slice(offset, from), style: "" });
    parts.push({ text: source.slice(from, to), style });
    offset = to;
  }
  if (offset < source.length) parts.push({ text: source.slice(offset), style: "" });
  return parts;
}
