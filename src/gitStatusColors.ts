import { fileAppearance, isHexColor, type FileTypeIndex } from "./appearance";

export const gitStatusNames = {
  A: "Added", M: "Modified", D: "Deleted", "?": "New",
  R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict",
} as const;

export type GitStatus = keyof typeof gitStatusNames;
export type GitStatusColors = {
  enabled: boolean;
  colors: Partial<Record<GitStatus, string>>;
};

export const gitStatuses = Object.keys(gitStatusNames) as GitStatus[];

export function gitStatusName(status: string) {
  return Object.hasOwn(gitStatusNames, status) ? gitStatusNames[status as GitStatus] : undefined;
}

export function readGitStatusColors(value: unknown): GitStatusColors {
  const saved = value as { enabled?: unknown; colors?: Record<string, unknown> } | null | undefined;
  const colors: GitStatusColors["colors"] = {};
  for (const status of gitStatuses) {
    const hex = saved?.colors?.[status];
    if (typeof hex === "string" && isHexColor(hex)) colors[status] = hex.toLowerCase();
  }
  return { enabled: saved?.enabled === true, colors };
}

export function gitFileColors(path: string, status: string, fileTypes: FileTypeIndex, preferences: GitStatusColors) {
  const { tone, color } = fileAppearance({ name: path }, fileTypes);
  const override = preferences.enabled && gitStatusName(status) ? preferences.colors[status as GitStatus] : undefined;
  return { tone, color, override };
}
