import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { ToolWindow } from "./ToolWindows";
import type { GitPaneDiffTarget } from "./GitPaneInspection";
import { NativeAppearancePicker } from "./AppearancePicker";
import { IncomingLanPairing } from "./LanPairing";
import { api, type NamedFile, windowsClient } from "./api";
import { installDiagnosticListeners, reportReactError } from "./diagnostics";
import { setLanguage } from "./i18n";
import { readDiagramWindow } from "./diagramWindow";
import { isFeaturePage } from "./featureOptions";
import { acceptWindowsPreferences, normalizePreferences, readPreferences, restoreWindowsPreferences, trackControlKeys } from "./preferences";
import { installTooltips } from "./tooltips";
import "./styles.css";

installDiagnosticListeners();
trackControlKeys();
installTooltips();
const label = isTauri() ? getCurrentWindow().label : "main";
const tool = window as Window & {
  __dirlumeComparison?: { left: NamedFile; right: NamedFile };
  __dirlumeGitDiff?: GitPaneDiffTarget;
  __dirlumeOptionsPage?: string;
};
const comparison = tool.__dirlumeComparison;
const gitDiff = tool.__dirlumeGitDiff;
const optionsPage = tool.__dirlumeOptionsPage;
const diagram = readDiagramWindow();
const windowsStartup = windowsClient && isTauri() && !diagram ? api.windowsStartup().catch(() => null) : Promise.resolve(null);
void windowsStartup.then(async (startup) => {
  const settings = await restoreWindowsPreferences(label === "main" && !diagram, startup?.administrator ?? true,
    startup?.workspace?.preferences);
  const preferences = settings?.preferences ? readPreferences(settings.preferences) :
    startup?.workspace ? normalizePreferences(startup.workspace.preferences) : readPreferences();
  acceptWindowsPreferences(preferences, Boolean(settings?.preferences || startup?.workspace));
  setLanguage(preferences.language);
  createRoot(document.getElementById("root")!, {
    onCaughtError: reportReactError,
    onRecoverableError: reportReactError,
    onUncaughtError: reportReactError,
  }).render(<>
    {label === "options" || comparison || diagram || gitDiff ? <ToolWindow initialPreferences={preferences} comparison={comparison} diagram={diagram} gitDiff={gitDiff}
      optionsPage={optionsPage && isFeaturePage(optionsPage) ? optionsPage : undefined} /> :
      <App initialPreferences={preferences} portableUpdateError={settings?.updateError} windowsSettingsError={settings?.settingsError}
        administrator={startup?.administrator} administratorWorkspace={startup?.workspace} administratorWorkspaceUnavailable={startup?.workspaceUnavailable} />}
    {label !== "options" && !diagram && !gitDiff && isTauri() && <NativeAppearancePicker />}
    {label === "main" && !diagram && isTauri() && <IncomingLanPairing />}
  </>);
});
