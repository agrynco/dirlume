import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { EditableTextMenu } from "./EditableTextMenu";
import { ToolWindow } from "./ToolWindows";
import type { GitDiffTarget } from "./GitPaneInspection";
import type { GitInspectionTarget } from "./gitInspection";
import type { ExtensionWindowData } from "./ExtensionViewerWindow";
import { NativeAppearancePicker } from "./AppearancePicker";
import { IncomingLanPairing } from "./LanPairing";
import { api, type NamedFile, windowsClient } from "./api";
import { installDiagnosticListeners, reportReactError } from "./diagnostics";
import { setLanguage } from "./i18n";
import { readDiagramWindow } from "./diagramWindow";
import type { FolderComparisonWindow } from "./folderComparison";
import { isFeaturePage } from "./featureOptions";
import { acceptWindowsPreferences, normalizePreferences, readPreferences, restoreWindowsPreferences, trackControlKeys } from "./preferences";
import { installTooltips } from "./tooltips";
import { restoreWorkspace } from "./workspace";
import "./styles.css";

installDiagnosticListeners();
trackControlKeys();
installTooltips();
// Chromium can keep :focus-visible on the checked option after reopening with the mouse.
function trackPickerInput(event: Event) {
  if (!(event.target instanceof Element)) return;
  event.target.closest("select:not([multiple], [size])")?.toggleAttribute("data-pointer-open", event.type === "pointerdown");
}
document.addEventListener("pointerdown", trackPickerInput, true);
document.addEventListener("keydown", trackPickerInput, true);
document.addEventListener("click", (event) => {
  const target = event.target;
  if (event.detail === 0 || !(target instanceof Element) || target.closest("select, button, input, textarea, a[href], summary, [contenteditable]")) return;
  const control = target.closest("label")?.control;
  // Keep the label as the accessible name without forwarding its pointer clicks to the picker.
  if (control instanceof HTMLSelectElement && !control.multiple && control.size <= 1) event.preventDefault();
}, true);
const label = isTauri() ? getCurrentWindow().label : "main";
const tool = window as Window & {
  __dirlumeComparison?: { left: NamedFile; right: NamedFile };
  __dirlumeFolderComparison?: FolderComparisonWindow;
  __dirlumeGitDiff?: GitDiffTarget | GitInspectionTarget;
  __dirlumeExtensionView?: ExtensionWindowData;
  __dirlumeOptionsPage?: string;
};
const comparison = tool.__dirlumeComparison;
const folderComparison = tool.__dirlumeFolderComparison;
const gitDiff = tool.__dirlumeGitDiff;
const extensionView = tool.__dirlumeExtensionView;
const optionsPage = tool.__dirlumeOptionsPage;
const diagram = readDiagramWindow();
const toolWindow = label === "options" || Boolean(comparison || folderComparison || diagram || gitDiff || extensionView);
const windowsStartup = windowsClient && isTauri() && !diagram ? api.windowsStartup().catch(() => null) : Promise.resolve(null);
void windowsStartup.then(async (startup) => {
  const [settings, workspace] = await Promise.all([
    restoreWindowsPreferences(label === "main" && !diagram, startup?.administrator ?? true, startup?.workspace?.preferences),
    toolWindow || startup?.workspace ? null : restoreWorkspace(),
  ]);
  const preferences = settings?.preferences ? readPreferences(settings.preferences) :
    startup?.workspace ? normalizePreferences(startup.workspace.preferences) : readPreferences();
  acceptWindowsPreferences(preferences, Boolean(settings?.preferences || startup?.workspace));
  setLanguage(preferences.language);
  createRoot(document.getElementById("root")!, {
    onCaughtError: reportReactError,
    onRecoverableError: reportReactError,
    onUncaughtError: reportReactError,
  }).render(<>
    {toolWindow ? <ToolWindow initialPreferences={preferences} comparison={comparison} folderComparison={folderComparison} diagram={diagram} gitDiff={gitDiff} extensionView={extensionView}
      optionsPage={optionsPage && isFeaturePage(optionsPage) ? optionsPage : undefined} /> :
      <App initialPreferences={preferences} initialWorkspace={workspace} portableUpdateError={settings?.updateError} windowsSettingsError={settings?.settingsError}
        administrator={startup?.administrator} administratorWorkspace={startup?.workspace} administratorWorkspaceUnavailable={startup?.workspaceUnavailable} />}
    <EditableTextMenu />
    {label !== "options" && !folderComparison && !diagram && !gitDiff && !extensionView && isTauri() && <NativeAppearancePicker />}
    {label === "main" && !diagram && isTauri() && <IncomingLanPairing />}
  </>);
});
