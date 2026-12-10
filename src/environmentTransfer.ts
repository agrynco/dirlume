import { api, environmentScopeNames, type EnvironmentScope, type EnvironmentValue } from "./api";
import { t } from "./i18n";

export type WritableEnvironmentScope = Exclude<EnvironmentScope, "process">;
export type EnvironmentTransferSource =
  | { kind: "scope"; scope: WritableEnvironmentScope; names: string[] }
  | { kind: "clipboard" }
  | { kind: "file"; directory: string; name: string };
export type EnvironmentTransferTarget =
  | { kind: "scope"; scope: WritableEnvironmentScope }
  | { kind: "folder"; directory: string };
export type EnvironmentTransfer = {
  source: EnvironmentTransferSource;
  target: EnvironmentTransferTarget;
  moving: boolean;
};
export type EnvironmentTransferValue = EnvironmentValue & { scope: WritableEnvironmentScope };

const format = "dirlume-environment";
const version = 1;
const maxExportBytes = 8 * 1024 * 1024;
const invalidExport = "This data is not a Dirlume environment export.";

export function writableEnvironmentScope(value: unknown): value is WritableEnvironmentScope {
  return value === "user" || value === "system";
}

function withinExportLimit(text: string) {
  return text.length <= maxExportBytes && new TextEncoder().encode(text).byteLength <= maxExportBytes;
}

function validDefinition(value: unknown): value is EnvironmentTransferValue {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Partial<EnvironmentTransferValue>;
  return typeof row.name === "string" && !!row.name && !/[=\0]/.test(row.name) &&
    typeof row.value === "string" && !row.value.includes("\0") &&
    (row.kind === "literal" || row.kind === "expandable") &&
    typeof row.source === "string" && (row.overriddenBy === null || typeof row.overriddenBy === "string") &&
    writableEnvironmentScope(row.scope);
}

export function encodeEnvironmentExport(values: EnvironmentTransferValue[]) {
  const text = JSON.stringify({ format, version, variables: values }, null, 2) + "\n";
  if (!withinExportLimit(text)) throw new Error("The environment export is too large.");
  return text;
}

function decodeEnvironmentExport(text: string): EnvironmentTransferValue[] {
  if (!withinExportLimit(text)) throw new Error("The environment export is too large.");
  try {
    const data = JSON.parse(text);
    if (data?.format === format && data.version === version &&
        Array.isArray(data.variables) && data.variables.length && data.variables.every(validDefinition)) {
      const names = new Set<string>();
      for (const { name } of data.variables) {
        if (names.has(name)) throw new Error(invalidExport);
        names.add(name);
      }
      return data.variables;
    }
  } catch {
    throw new Error(invalidExport);
  }
  throw new Error(invalidExport);
}

export async function loadEnvironmentTransfer(source: EnvironmentTransferSource) {
  if (source.kind === "scope") {
    const values = await Promise.all(source.names.map(async (name) => {
      const value = await api.environmentValue(source.scope, name);
      if (!value) throw new Error("Could not read the variables for review.");
      return { ...value, scope: source.scope };
    }));
    return { values, text: null };
  }
  const text = source.kind === "clipboard" ? await api.clipboardText() :
    await api.readEnvironmentExport(source.directory, source.name);
  return { values: decodeEnvironmentExport(text), text };
}

export function environmentTransferLabel(source: EnvironmentTransferSource) {
  if (source.kind === "scope") return t(environmentScopeNames[source.scope]);
  return source.kind === "clipboard" ? t("Clipboard") : source.name;
}

export function sameEnvironmentValue(current: EnvironmentValue | null, expected: EnvironmentValue) {
  return !!current && current.name === expected.name && current.source === expected.source &&
    current.value === expected.value && current.kind === expected.kind;
}
