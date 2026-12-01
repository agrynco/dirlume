import { useState, type CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import { basePalette, fileAppearance, fileTypeIndex, resolveAppearance, useSystemTheme, type FileTypeIndex } from "./appearance";
import { Button } from "./Button";
import { ColorPicker } from "./ColorPicker";
import { DialogIconButton } from "./DialogActions";
import { gitFileColors, gitStatuses, gitStatusNames, type GitStatus, type GitStatusColors } from "./gitStatusColors";
import { t } from "./i18n";
import type { Preferences } from "./preferences";
import { SettingSearchLabel } from "./SettingSearchLabel";

const examples: Record<GitStatus, string> = {
  A: "src/files.ts", M: "src/commands.ts", D: "docs/old-guide.md", "?": "README.md",
  R: "docs/overview.md", C: "assets/preview.png", T: "config.json", U: "CHANGELOG.md",
};

export function GitFilename({ path, label = path, tooltip = label, status, fileTypes, colors }: {
  path: string;
  label?: string;
  tooltip?: string;
  status: string;
  fileTypes: FileTypeIndex;
  colors: GitStatusColors;
}) {
  const { tone, color, override } = gitFileColors(path, status, fileTypes, colors);
  const inherited = color ?? (tone && tone !== "custom" ? "var(--" + tone + ")" : undefined);
  return <span className="git-filename" title={tooltip}
    style={{ "--git-filename-color": override ?? inherited } as CSSProperties}>{label}</span>;
}

export function GitStatusSettings({ preferences, onChange }: {
  preferences: Preferences;
  onChange: (settings: GitStatusColors) => void;
}) {
  const { gitStatusColors } = preferences;
  const [picker, setPicker] = useState<{ status: GitStatus; initial: string; previous?: string }>();
  const { theme, scheme } = resolveAppearance(preferences, useSystemTheme());

  function setColor(status: GitStatus, color?: string) {
    const colors = { ...gitStatusColors.colors };
    if (color) colors[status] = color;
    else delete colors[status];
    onChange({ ...gitStatusColors, colors });
  }

  function chooseColor(status: GitStatus) {
    const previous = gitStatusColors.colors[status];
    const { tone, color } = fileAppearance({ name: examples[status] }, fileTypeIndex(scheme?.fileTypes));
    const palette = basePalette(theme, scheme);
    const inherited = color ?? palette[tone && tone !== "custom" ? tone : "panel-ink"] ?? "#536372";
    setPicker({ status, initial: previous ?? inherited, previous });
  }

  return <div className="dialog-body git-status-settings">
    <div className="git-status-toolbar">
      <label className="field-checkbox">
        <input type="checkbox" checked={gitStatusColors.enabled}
          onChange={(event) => onChange({ ...gitStatusColors, enabled: event.target.checked })} />
        <SettingSearchLabel label="Use status color overrides" aliases={["Git", "Git Changes", "Status colors"]} />
      </label>
      <Button type="button" disabled={!Object.keys(gitStatusColors.colors).length}
        onClick={() => onChange({ ...gitStatusColors, colors: {} })}><RotateCcw aria-hidden="true" />{t("Reset all status colors")}</Button>
    </div>
    <div className="git-status-colors">
      {gitStatuses.map((status) => {
        const label = gitStatusNames[status];
        const custom = gitStatusColors.colors[status];
        return <div className="git-status-color" key={status}>
          <SettingSearchLabel label={label} aliases={["Git", "Status colors"]} />
          <Button type="button" className="color-swatch" aria-haspopup="dialog" aria-label={t("{0} color", t(label))}
            style={{ "--swatch": custom ?? "transparent" } as CSSProperties} onClick={() => chooseColor(status)} />
          <span className="appearance-value">{custom ?? t("Inherited")}</span>
          <DialogIconButton label={t("Clear {0} color", t(label))} disabled={!custom} onClick={() => setColor(status)}><RotateCcw /></DialogIconButton>
        </div>;
      })}
    </div>
    {picker && <ColorPicker label={gitStatusNames[picker.status]} initial={picker.initial}
      onChange={(hex) => setColor(picker.status, hex)}
      onCommit={() => {
        if (!gitStatusColors.colors[picker.status]) setColor(picker.status, picker.initial);
        setPicker(undefined);
      }}
      onCancel={() => { setColor(picker.status, picker.previous); setPicker(undefined); }} />}
  </div>;
}

export function GitStatusPreview({ fileTypes, colors }: { fileTypes: FileTypeIndex; colors: GitStatusColors }) {
  const [selected, select] = useState<GitStatus>();
  return <div className="git-status-preview git-branch-group" role="group" aria-label={t("Git Changes")}>
    {gitStatuses.map((status) => <Button key={status} type="button" aria-pressed={status === selected}
      onClick={() => select((old) => old === status ? undefined : status)}>
      <GitFilename path={examples[status]} status={status} fileTypes={fileTypes} colors={colors} />
      <small>{t(gitStatusNames[status])}</small>
    </Button>)}
  </div>;
}
