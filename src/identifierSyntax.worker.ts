import { classifyIdentifiers } from "./identifierSyntax";

self.onmessage = async ({ data }: MessageEvent<{ id: number; source: string; language: string }>) => {
  const spans = await classifyIdentifiers(data.source, data.language).catch(() => []);
  self.postMessage({ id: data.id, spans });
};
