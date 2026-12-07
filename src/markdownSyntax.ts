import { LanguageDescription } from "@codemirror/language";
import { languageChoices } from "./syntaxCatalog";
import { requestIdentifierSpans, sourceHighlight } from "./sourceHighlight";

export type MarkdownCodePart = { text: string; style: string };

export async function highlightMarkdownCode(source: string, fence: string): Promise<MarkdownCodePart[] | null> {
  const name = fence.toLowerCase();
  const language = LanguageDescription.matchLanguageName(languageChoices, name === "pwsh" ? "powershell" : name, false)
    ?? languageChoices.find(({ extensions }) => extensions.includes(name));
  if (!language) return null;
  const [{ language: support }, identifiers] = await Promise.all([language.load(), requestIdentifierSpans(source, language.name).catch(() => [])]);
  const parts: MarkdownCodePart[] = [];
  let offset = 0;
  for (const { from, to, style } of sourceHighlight(support.parser.parse(source), identifiers, language.name)) {
    if (from > offset) parts.push({ text: source.slice(offset, from), style: "" });
    parts.push({ text: source.slice(from, to), style });
    offset = to;
  }
  if (offset < source.length) parts.push({ text: source.slice(offset), style: "" });
  return parts;
}
