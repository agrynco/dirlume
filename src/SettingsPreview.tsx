import type { DiffOptions } from "./diffOptions";
import type { DiffBlock } from "./compare.worker";
import { DiffRows } from "./DiffRows";
import { t } from "./i18n";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { Check, File, Folder, FolderTree, Settings2 } from "lucide-react";
import { applyAppearance, colorKeysForSurface, fileAppearance, fileTypeIndex, fontGroups, resolveAppearance, useSystemTheme, type FileTypeIndex, type Surface } from "./appearance";
import type { AppearanceSection } from "./AppearanceSettings";
import { shortcutBindings, showShortcut, type Preferences } from "./preferences";
import { viewFontKeys, viewFonts } from "./viewFonts";
import { optionSurfaces, type FeaturePage } from "./featureOptions";
import { pickedSurface, pickLabel, type AppearancePick } from "./appearancePick";
import { GitStatusPreview } from "./GitStatusSettings";
import { windowsClient } from "./api";

type PreviewPage = AppearanceSection | FeaturePage | "viewFonts" | "general" | "shortcuts" | "gitColors" | "gitShortcuts";

const toolbarIconStyle = { color: "var(--main-toolbar-icon, var(--muted))" };

function DriveHoverSample() {
  return <div className="preview-toolbar" style={{ background: "var(--panel-header)", color: "var(--panel-ink)" }}>
    <span className="preview-picked-element preview-drive-hover"><Folder aria-hidden="true" />{t("Documents")}</span>
  </div>;
}

function DialogFontSamples({ showRows = false }: { showRows?: boolean }) {
  return <div className="preview-dialogs">
    <div className="preview-dialog">
      <div className="preview-dialog-label">{t(fontGroups.dialog.label)}</div>
      <strong>{t("Copy report.pdf")}</strong>
      <div className="preview-field">{t("Downloads")}</div>
      {showRows && <div className="preview-dialog-rows">
        <span>{t("Home")}</span>
        <span data-alternate-row>{t("Desktop")}</span>
      </div>}
      <div className="preview-dialog-actions"><span className="preview-primary">{t("Copy")}</span></div>
    </div>
    <div className="preview-dialog preview-options">
      <div className="preview-dialog-label">{t(fontGroups.options.label)}</div>
      <strong>{t("Appearance")}</strong>
      <div className="preview-field">{t("Color scheme")}</div>
      <div className="preview-dialog-actions"><span className="preview-primary">{t("Apply")}</span></div>
    </div>
  </div>;
}

const fileSamples = ["main.rs", "notes.md", "report.pdf", "photo.png", "logo.svg", "recording.mp4", "backup.zip", "config.json", "setup.exe"];
const hiddenSample = { name: ".env", hidden: true };
const systemSample = { name: "System Volume Information", directory: true, hidden: true, system: true };

function Samples({ hidden, all, groups, showMarkedCursor }: { hidden: boolean; all: boolean; groups: FileTypeIndex; showMarkedCursor?: boolean }) {
  const files = all ? fileSamples : ["main.rs", "notes.md", "photo.png"];
  const samples: Parameters<typeof fileAppearance>[0][] = files.map((name) => ({ name }));
  if (all || hidden) samples.push(hiddenSample);
  if (all) samples.push(systemSample);
  return (
    <div className={`preview-files${all ? " preview-file-types" : ""}`}>
      {!all && <div className="preview-folder"><Folder /> {t("Project")}</div>}
      {samples.map((entry, index) => {
        const { tone, color, family } = fileAppearance(entry, groups);
        const currentMarked = showMarkedCursor && index === 2;
        const selection = currentMarked ? " preview-file-current-marked" : !all && index === 1 ? " preview-file-selected" : "";
        return <div className={`preview-file${selection}`} key={entry.name} data-alternate-row={(index + Number(!all)) % 2 ? true : undefined}>
          {currentMarked ? <Check /> : entry.directory ? <Folder /> : <File />}
          <span style={{ color: selection ? undefined : color ?? (tone && tone !== "custom" ? `var(--${tone})` : undefined),
            fontFamily: family ? `${CSS.escape(family)}, var(--panel-font)` : undefined }}>{entry.name}</span>
        </div>;
      })}
    </div>
  );
}

function CodeSample({ style, surface }: { style?: CSSProperties; surface?: Surface } = {}) {
  return <pre className="preview-code" data-text-surface={surface} style={style}><span className="syntax-comment">// {t("Preview settings")}</span>{"\n"}
    <span className="syntax-keyword">const</span> options = {"{"}{"\n  "}
    <span className="syntax-property">name</span>: <span className="syntax-string">"Dirlume"</span>,{"\n  "}
    <span className="syntax-property">zoom</span>: <span className="syntax-number">100</span>{"\n}"};</pre>;
}

function SurfacePreview({ surface, preferences }: { surface: Surface; preferences: Preferences }) {
  if (surface === "terminal-empty") return <div className="surface-preview">
    <div className="surface-preview-label">{t(fontGroups[surface].label)}</div>
    <div className="pane-empty terminal-empty" style={{ background: "var(--terminal-bg)" }}>
      {t("Choose a local or SSH folder to open a terminal.")}
    </div>
  </div>;
  const [background, ink] = colorKeysForSurface(surface);
  const view = viewFontKeys.find((key) => viewFonts[key].group === surface);
  const style = {
    background: `var(--${background})`, color: `var(--${ink})`,
    fontFamily: `var(--${surface}-font)`, fontSize: (view && preferences.viewFontSizes[view]) ?? `var(--${surface}-size)`,
  };
  const cmd = windowsClient && preferences.windowsTerminalShell === "cmd" &&
    (surface === "terminal" || surface === "command");
  const sample = cmd ? "dir /w" : view ? viewFonts[view].sample : surface === "compare" ? "README.txt" : "$ dirlume";
  return <div className="surface-preview">
    <div className="surface-preview-label">{t(fontGroups[surface].label)}</div>
    {surface === "viewer" || surface === "editor" ? <CodeSample surface={surface} style={style} /> :
      <pre className="preview-code" style={style}>
        {windowsClient && (surface === "terminal" || surface === "command") && <>
          {cmd ? "" : "PS "}<span style={{ color: "var(--terminal-directory)" }}>C:\Demo</span>{cmd ? ">" : "> "}
        </>}
        {surface === "compare" ? <><span style={{ background: "var(--compare-removed)" }}>− dirlume.txt</span>{"\n"}
          <span style={{ background: "var(--compare-added)" }}>+ README.txt</span></> :
          surface === "markdown" ? <><span style={{ color: "var(--markdown-link)", textDecoration: "underline" }}>{t(sample)}</span>{" "}
            <span style={{ background: "var(--markdown-search)", color: "var(--markdown-search-ink)" }}>Dirlume</span></> : t(sample)}
      </pre>}
  </div>;
}

function PickPreview({ pick, preferences }: { pick: AppearancePick; preferences: Preferences }) {
  if (pick.target === "drivePlaceButton") return <DriveHoverSample />;
  const background = ["panel-current-marked-bg", "danger-action", "accent-fill", "panel-selection", "panel-inactive-selection", "viewer-bg", "text-bg", "dialog-input",
    "document-header", "document-search-bg", "editor-shortcuts-bg", "dialog-header", "dialog-bg", "mermaid-node-bg", "panel-header", "panel-bg", "titlebar-bg", "command-strip-bg", "file-actions-bg", "raised", "surface", "canvas"]
    .find((color) => pick.colors.some((item) => item === color));
  const foreground = ["panel-selected-ink", "panel-marked", "on-danger-action", "on-accent", ...pick.colors.filter((color) => color.startsWith("file-")),
    "mermaid-node-ink", "dialog-ink", "text-ink", "panel-ink", "muted", "ink"]
    .find((color) => pick.colors.some((item) => item === color));
  const style: CSSProperties = {
    background: pick.layout === "twin" && pick.row === "current" && pick.colors.includes("accent")
      ? "color-mix(in srgb, var(--accent) 20%, var(--panel-bg))" : background && `var(--${background})`,
    color: background === "document-search-bg" || background === "editor-shortcuts-bg" ? `var(--${background}-ink)` :
      foreground && `var(--${foreground})`,
    fontFamily: pick.font && `var(--${pick.font}-font)`,
    fontSize: (pick.view && preferences.viewFontSizes[pick.view]) || (pick.font && `var(--${pick.font}-size)`),
    borderColor: pick.colors.includes("accent") ? "var(--accent)" : "var(--line)",
  };
  return <div className={`preview-picked-element${pick.row === "currentMarked" ? " preview-file-current-marked" : ""}`}
    style={style}>{pick.target === "mainToolbarIcon" && <Settings2 style={toolbarIconStyle} aria-hidden="true" />}{pickLabel(pick)}</div>;
}

function DiffPreview({ diff, size }: { diff: DiffOptions; size?: number }) {
  const row = (number: number, left: string, right = left) => ({ left: { number, text: left }, right: { number, text: right } });
  const range = (start: number) => ({ start, length: 1 });
  const indent = row(3, '  "enabled": true,', '    "enabled": true,');
  const blocks: DiffBlock[] = [
    { group: 0, rows: [row(1, '{ "version": 1,', '{ "version": 2,')], ranges: { left: range(1), right: range(1) } },
    { group: null, rows: [row(2, '  "path": "Documents/Projects/Dirlume/Examples/Comparisons/Settings/Long file name.json",')] },
    diff.whitespace ? { group: 1, rows: [indent], ranges: { left: range(3), right: range(3) } } : { group: null, rows: [indent] },
    { group: null, rows: Array.from({ length: 8 }, (_, i) => row(i + 4, '  "item' + i + '": ' + i + ',')) },
    { group: null, rows: [row(12, '  "zoom": 100 }')] },
  ];
  return <div className="comparison" data-layout={diff.layout} data-wrap={diff.wrap}
    style={{ "--comparison-columns": "minmax(0,1fr) var(--comparison-gutter) minmax(0,1fr)",
      fontSize: size ?? "var(--compare-size)" } as CSSProperties}>
    {blocks.map((block, index) => diff.collapse && block.group === null && block.rows.length > 6
      ? <div key={index} className="diff-unchanged">{t("Show {0} unchanged lines", block.rows.length)}</div>
      : <DiffRows key={index} block={block} current={0} split={diff.layout === "side-by-side"}
        connectors={diff.connectors} wrap={diff.wrap} />)}
  </div>;
}

export function SettingsPreview({ page, preferences, pick, diff }: { diff: DiffOptions; page: PreviewPage; preferences: Preferences; pick?: AppearancePick }) {
  const preview = useRef<HTMLDivElement>(null);
  const { theme, scheme } = resolveAppearance(preferences, useSystemTheme());
  const groups = fileTypeIndex(scheme?.fileTypes);
  const shortcuts = shortcutBindings(preferences);
  const fontViews = page === "viewFonts" ? viewFontKeys : null;
  const surface = pick && pickedSurface(pick);
  const surfaces = page === "viewer" || page === "editor" || page === "terminal" || page === "text" ? optionSurfaces[page] : [];
  useLayoutEffect(() => {
    if (preview.current) applyAppearance(theme, scheme, preview.current, preferences.retainedFonts, preferences.alternatingRows);
  }, [theme, scheme, preferences.retainedFonts, preferences.alternatingRows]);

  return (
    <section className="settings-preview" aria-label={t("Settings preview")}>
      <h3>{t("Preview")}</h3>
      <div className="preview-frame" ref={preview}>
        {pick ? surface ? <SurfacePreview surface={surface} preferences={preferences} /> : <PickPreview pick={pick} preferences={preferences} /> : page === "diff" ? (
          <DiffPreview diff={diff} size={preferences.viewFontSizes.compare} />
        ) : page === "dialogs" ? (
          <DialogFontSamples showRows />
        ) : fontViews ? (
          <dl className="preview-view-fonts">
            {fontViews.map((view) => {
              const { label, group, family, sample } = viewFonts[view];
              return <div key={view}>
                <dt>{t(label)}</dt>
                <dd style={{ fontSize: preferences.viewFontSizes[view] ?? `var(--${group}-size)`, fontFamily: `var(${family})` }}>{t(sample)}</dd>
              </div>;
            })}
          </dl>
        ) : page === "text" ? (
          <>
            <pre className="preview-code">AddScoped&lt;<span className="identifier-generic-interface">IService</span>, <span className="identifier-generic-class">Service</span>&gt;();</pre>
            <CodeSample />
          </>
        ) : surfaces.length ? (
          <>
            {surfaces.map((surface) => <SurfacePreview key={surface} surface={surface} preferences={preferences} />)}
          </>
        ) :
          page === "files" ? <Samples hidden={preferences.hidden} groups={groups} all /> :
          page === "gitColors" ? <GitStatusPreview fileTypes={groups} colors={preferences.gitStatusColors} /> :
          page === "gitShortcuts" ? (
            <div className="preview-shortcuts">
              {([["Git View", "gitView"], ["Git Changes", "gitChanges"],
                ["Show diff in Git Changes", "gitChangesDiff"], ["Open Git context menu", "gitContextMenu"]] as const).map(([label, command]) => (
                <span key={command}>{t(label)}<kbd>{showShortcut(shortcuts[command][0]) || t("Unassigned")}</kbd></span>
              ))}
            </div>
          ) :
          page === "shortcuts" ? (
            <div className="preview-shortcuts">
              {([["View", "view"], ["Edit", "edit"], ["Find files", "search"], ["Copy", "copy"]] as const).map(([label, command]) => (
                <span key={command}>{t(label)}<kbd>{showShortcut(shortcuts[command][0]) || t("Unassigned")}</kbd></span>
              ))}
            </div>
          ) : (
            <>
              {page === "fonts" && <DialogFontSamples />}
              <div className="preview-toolbar" style={page === "window" ? { background: "var(--titlebar-bg, var(--surface))" } : undefined}>
                <FolderTree />{t("Project")}<span className="preview-toolbar-action">{t("Connect")}</span>
                {page === "window" && <Settings2 style={toolbarIconStyle} aria-hidden="true" />}
              </div>
              {page === "panels" && <DriveHoverSample />}
              <div className={page === "fonts" ? "preview-fonts" : undefined}>
                <Samples hidden={preferences.hidden} groups={groups} all={false} showMarkedCursor={page === "panels" || page === "filePanels"} />
                {page === "fonts" && <CodeSample />}
              </div>
              {page === "window" && <>
                <div className="preview-toolbar" style={{ background: "var(--command-strip-bg, transparent)" }}>{t("Compact terminal strip")}</div>
                <div className="preview-toolbar" style={{ background: "var(--file-actions-bg, transparent)" }}>{t("File actions")}</div>
                <div className="preview-toolbar" style={{ background: "var(--document-search-bg)", color: "var(--document-search-bg-ink)" }}>{t("Document search toolbar")}</div>
                <div className="preview-toolbar" style={{ background: "var(--editor-shortcuts-bg)", color: "var(--editor-shortcuts-bg-ink)" }}>{t("Editor shortcuts")}</div>
              </>}
            </>
          )}
      </div>
    </section>
  );
}
