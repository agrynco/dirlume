import ts from "typescript-language-service";
import type { CodeRequest, CodeResponse, CodeSymbol } from "./editorAnalysis";

function analyze({ source, sources, root, ignoreCase, offset, navigation = "implementation", diagnostics }: CodeRequest): CodeResponse {
  const key = (path: string) => ignoreCase ? path.toLowerCase() : path;
  const files = new Map([...sources, source].map((file) => [key(file.path), file]));
  const snapshots = new Map([...files].map(([path, { text }]) => [path, ts.ScriptSnapshot.fromString(text)]));
  const directories = new Set<string>();
  for (const path of files.keys()) for (let end = path.lastIndexOf("/"); end >= 0; end = path.lastIndexOf("/", end - 1)) {
    directories.add(path.slice(0, end));
    if (end === 0) break;
  }
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({
      allowJs: true, noLib: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext,
    }),
    getScriptFileNames: () => [...files.values()].map(({ path }) => path),
    getScriptVersion: () => "0",
    getScriptSnapshot: (path) => snapshots.get(key(path)),
    getCurrentDirectory: () => root,
    getDefaultLibFileName: () => "",
    useCaseSensitiveFileNames: () => !ignoreCase,
    fileExists: (path) => files.has(key(path)),
    readFile: (path) => files.get(key(path))?.text,
    directoryExists: (path) => directories.has(key(path)),
  });
  try {
    if (diagnostics) return { symbols: [], targets: [], findings: service.getSyntacticDiagnostics(source.path).slice(0, 500).map((item) => ({
      from: item.start ?? 0, to: (item.start ?? 0) + (item.length ?? 0),
      severity: item.category === ts.DiagnosticCategory.Error ? "error" : item.category === ts.DiagnosticCategory.Warning ? "warning" : "information",
      message: ts.flattenDiagnosticMessageText(item.messageText, "\n"),
    })) };
    if (offset === undefined) {
      const symbol = (item: ts.NavigationTree): CodeSymbol => ({
        name: item.text, offset: (item.nameSpan ?? item.spans[0]).start,
        children: item.childItems?.map(symbol).sort((left, right) => left.offset - right.offset) ?? [],
      });
      const root = service.getNavigationTree(source.path);
      return { symbols: root.childItems?.map(symbol).sort((left, right) => left.offset - right.offset) ?? [], targets: [] };
    }
    const implementations = navigation === "implementation" ? service.getImplementationAtPosition(source.path, offset)
      ?.filter(({ fileName }) => files.has(key(fileName))) : undefined;
    const locations = navigation === "usages"
      ? service.findReferences(source.path, offset)?.flatMap(({ definition, references }) => references.filter((reference) =>
        !reference.isDefinition && (reference.fileName !== definition.fileName || reference.textSpan.start !== definition.textSpan.start))) ?? []
      : implementations?.length ? implementations : service.getDefinitionAtPosition(source.path, offset) ?? [];
    const targets = locations.flatMap((target) => {
      const file = files.get(key(target.fileName));
      return file ? [{ path: file.path, offset: target.textSpan.start, label: "name" in target ? target.name : undefined }] : [];
    });
    return { symbols: [], targets: [...new Map(targets.map((target) => [target.path + ":" + target.offset, target])).values()] };
  } finally {
    service.dispose();
  }
}

self.onmessage = ({ data }: MessageEvent<CodeRequest>) => {
  try { self.postMessage(analyze(data)); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
