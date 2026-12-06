import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo } from "@tauri-apps/api/event";
import { applyAppearance, isLightTheme, resolveAppearance, useSystemTheme } from "./appearance";
import { reportFrontendError } from "./diagnostics";
import { saveDialogSize } from "./Dialog";
import { helpIsOpen, useHelpShortcut } from "./contextHelp";
import { setLanguage, t } from "./i18n";
import { acceptWindowsPreferences, bindingMatches, eventShortcut, persistPreferences, preferenceKey, readPreferences, shortcutBindings, type Preferences } from "./preferences";
import { Settings } from "./Settings";
import type { FeaturePage } from "./featureOptions";
import { CompareDialog } from "./TextTools";
import { pickFromDesktop } from "./AppearancePicker";
import { windowsClient, type NamedFile } from "./api";
import { useFontZoom } from "./useFontZoom";
import { resizeViewFont } from "./viewFonts";
import { DiagramViewer } from "./MermaidDiagram";
import type { DiagramWindowData } from "./diagramWindow";
import { GitCommitDiff, GitPaneInspection, gitDiffTitle, type GitDiffTarget } from "./GitPaneInspection";
import { GitInspectionWindow } from "./GitInspectionWindow";
import { gitInspectionTitle, type GitInspectionTarget } from "./gitInspection";
import { ExtensionViewerWindow, type ExtensionWindowData } from "./ExtensionViewerWindow";
import { hasThemedWindowFrame, WindowControls, WindowTitleBar } from "./WindowControls";
import { WindowResizeMarker } from "./ResizeGrip";
import { FolderComparisonDialog } from "./FolderComparisonDialog";
import type { FolderComparisonWindow } from "./folderComparison";

const HelpDialog = lazy(() => import("./HelpDialog"));

export function ToolWindow({ initialPreferences, comparison, folderComparison, diagram, gitDiff, extensionView, optionsPage }: {
  initialPreferences: Preferences;
  comparison?: { left: NamedFile; right: NamedFile };
  folderComparison?: FolderComparisonWindow;
  diagram?: DiagramWindowData;
  gitDiff?: GitDiffTarget | GitInspectionTarget;
  extensionView?: ExtensionWindowData;
  optionsPage?: FeaturePage;
}) {
  const [preferences, setPreferences] = useState(initialPreferences);
  const latest = useRef(preferences);
  latest.current = preferences;
  const shortcuts = shortcutBindings(preferences);
  useFontZoom(shortcuts.zoomFont, preferences.viewFontSizes, (view, change, base) => {
    const current = latest.current;
    const sizes = resizeViewFont(current.viewFontSizes, view, change, base);
    if (sizes === current.viewFontSizes) return;
    const next = { ...current, viewFontSizes: sizes };
    latest.current = next;
    setPreferences(next);
    void persistPreferences(next).catch((error: unknown) => {
      reportFrontendError("save_preferences", error);
    });
  });
  const inspection = gitDiff && "kind" in gitDiff && gitDiff.kind !== "commit" ? gitDiff : undefined;
  const gitText = inspection?.kind === "blame" || inspection?.kind === "revision";
  const [help, setHelp] = useHelpShortcut(shortcuts.help, extensionView ? "extensions" : diagram || gitText ? "viewer" : gitDiff ? "gitView" : comparison || folderComparison ? "compare" : "general",
    () => extensionView ? { plugin: extensionView.place.plugin, topic: extensionView.place.help } : undefined);
  const { scheme, theme } = resolveAppearance(preferences, useSystemTheme());
  const title = extensionView ? extensionView.view.title : inspection ? gitInspectionTitle(inspection) : gitDiff ?
    gitDiffTitle(gitDiff.path, "kind" in gitDiff && gitDiff.kind === "commit" ? gitDiff.commit : undefined) :
    t(diagram ? "Mermaid diagram" : comparison ? "Compare files" : folderComparison ? "Compare folders" : "Options");
  const windowHandle = isTauri() ? getCurrentWindow() : null;

  useLayoutEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(theme, scheme, document.documentElement, preferences.retainedFonts, preferences.alternatingRows);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme, scheme, preferences.retainedFonts, preferences.alternatingRows]);

  useEffect(() => {
    // Forcing a native Windows theme also overrides the system color query in WebView2.
    if (!windowsClient) void windowHandle?.setTheme(isLightTheme(theme) ? "light" : "dark").catch(() => {});
    document.title = title;
    void windowHandle?.setTitle(title).catch(() => {});
  }, [theme, title]);

  useEffect(() => {
    if (!isTauri()) return;
    const window = getCurrentWindow();
    void window.show().then(() => window.setFocus()).catch((error: unknown) => {
      reportFrontendError("show_tool_window", error, "native_error");
    });
  }, []);

  useEffect(() => {
    const saveSize = () => {
      void windowHandle?.isMaximized().then((maximized) => {
        if (!maximized && innerWidth >= 600 && innerHeight >= 380) {
          saveDialogSize("options", { width: innerWidth, height: innerHeight });
        }
      }).catch(() => {});
    };
    if (!comparison && !folderComparison && !diagram && !gitDiff && !extensionView) {
      window.addEventListener("resize", saveSize);
    }
    const sync = (event: StorageEvent) => {
      if (event.key !== preferenceKey) return;
      const next = readPreferences();
      acceptWindowsPreferences(next);
      setLanguage(next.language);
      setPreferences(next);
    };
    window.addEventListener("storage", sync);
    return () => {
      if (!comparison && !folderComparison && !diagram && !gitDiff && !extensionView) window.removeEventListener("resize", saveSize);
      window.removeEventListener("storage", sync);
    };
  }, [comparison, folderComparison, diagram, gitDiff, extensionView]);

  const reportDirty = (dirty: boolean) => emitTo("main", "dirlume:comparison-dirty", { label: windowHandle?.label, dirty });
  const close = () => {
    if (comparison) void reportDirty(false).finally(() => windowHandle?.destroy()).catch(() => {});
    else if (windowHandle) void windowHandle.close();
    else window.close();
  };
  const closeGitDiff = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || helpIsOpen()) return;
    const shortcut = eventShortcut(event);
    const closes = gitText || extensionView ? bindingMatches(shortcuts.cancelText, shortcut) || bindingMatches(shortcuts.closeText, shortcut) :
      bindingMatches(shortcuts.gitCloseDiff, shortcut);
    if (!closes) return;
    event.preventDefault();
    if (!event.repeat) close();
  });
  useEffect(() => {
    if (!gitDiff && !extensionView) return;
    function onKeyDown(event: KeyboardEvent) { closeGitDiff(event); }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [gitDiff, extensionView]);
  const diffShortcuts = { previousShortcut: shortcuts.previousChange, nextShortcut: shortcuts.nextChange, swapShortcut: shortcuts.swap };
  const tool = extensionView ? <ExtensionViewerWindow data={extensionView} shortcuts={shortcuts} /> : gitDiff ? ("kind" in gitDiff ? (gitDiff.kind === "commit" ? <GitCommitDiff target={gitDiff} shortcuts={diffShortcuts} /> :
      <GitInspectionWindow target={gitDiff} shortcuts={diffShortcuts} menuShortcut={shortcuts.gitContextMenu} backShortcut={shortcuts.cancelText} />) :
      <GitPaneInspection target={gitDiff} shortcuts={diffShortcuts} />) :
      diagram ? <DiagramViewer diagram={diagram} shortcuts={shortcuts} onClose={close} /> :
      comparison ? <CompareDialog {...comparison} standalone
      previousShortcut={shortcuts.previousChange} nextShortcut={shortcuts.nextChange} swapShortcut={shortcuts.swap}
      onDirtyChange={(dirty) => { void reportDirty(dirty).catch(() => {}); }} onClose={close} /> :
      folderComparison ? <FolderComparisonDialog roots={folderComparison.roots} standalone onClose={close}
        onCompareFile={(path) => emitTo("main", "dirlume:compare-folder-file", { key: folderComparison.key, label: windowHandle?.label, path })} /> :
      <Settings standalone initialPage={optionsPage} preferences={preferences} onClose={close} onPick={pickFromDesktop} onChange={async (draft) => {
      const next = readPreferences();
      for (const key of Object.keys(draft) as (keyof Preferences)[]) {
        if (JSON.stringify(draft[key]) !== JSON.stringify(preferences[key])) Object.assign(next, { [key]: draft[key] });
      }
      await persistPreferences(next);
      setLanguage(next.language);
      setPreferences(next);
      return next;
    }} />;
  const themed = (extensionView || gitDiff) && hasThemedWindowFrame();
  return <>
    {themed ? <div className="tool-window-shell">
      <WindowTitleBar title={title}><WindowControls /></WindowTitleBar>
      <div className="tool-window-body">{tool}</div>
      <WindowResizeMarker edges />
    </div> : tool}
    {help && <Suspense fallback={null}>
      <HelpDialog initialTopic={help.topic} extension={help.extension} side={help.side} language={preferences.language}
        searchShortcuts={shortcuts.searchHelp} onClose={() => setHelp(null)} />
    </Suspense>}
  </>;
}
