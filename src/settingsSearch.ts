import { windowsClient } from "./api";
import { builtInThemes, colorGroups, colorKeysForSurface, colorLabels, fontGroups, mermaidColors, viewerColors, type Surface } from "./appearance";
import { featureOptions, optionSurfaces, type FeaturePage } from "./featureOptions";
import { gitStatusNames } from "./gitStatusColors";
import { languages, t } from "./i18n";
import { menuAlignmentTerms } from "./MenuAlignmentSetting";
import { panelFields, panelModeIds, panelModeNames, panelNameOptions } from "./panelModes";
import { actionButtonWidths, commandLabel, commandNames, commands, defaultBindings, panelLayouts, showShortcut, type Command } from "./preferences";
import { matchesSettings } from "./SettingSearchLabel";
import { viewFonts } from "./viewFonts";

type Setting = { label: string; aliases: readonly string[] };
type Page = { id: string; path: readonly string[]; controls: readonly Setting[] };
type SettingsMatch = { label: string; path: string[] };

const setting = (label: string, ...aliases: string[]): Setting => ({ label, aliases });
const settings = (labels: readonly string[]) => labels.map((label) => setting(label));

function fontControls(label: string, familyOnly = false) {
  const family = setting("Font family", label, "Installed fonts");
  return familyOnly ? [family] : [family, setting("Size (px)", label, "Font size")];
}

function surfaceControls(surfaces: readonly Surface[]) {
  return surfaces.flatMap((surface) => [
    ...fontControls(fontGroups[surface].label, surface === "terminal-empty"),
    ...colorKeysForSurface(surface).map((color) => setting(colorLabels[color], fontGroups[surface].label)),
  ]);
}

const featureControls: Record<FeaturePage, Setting[]> = {
  diff: settings(["Comparison", "Layout", "Unified", "Side-by-side", "Show change connectors",
    "Show whitespace changes", "Wrap long lines", "Collapse unchanged sections", "Font and colors"]),
  filePanels: [
    setting("Show hidden files"), setting("Right-click selection"),
    setting("Panel layout", ...Object.values(panelLayouts)),
    setting("Action button width", ...Object.values(actionButtonWidths)), setting("Hide action button icons"),
    ...settings(Object.values(colorGroups.panels.colors)),
  ],
  viewer: [
    setting("Max width (px)", "Reading area", "Maximum content width (px)", "Full width"),
    setting("Default diagram scale (%)", "Mermaid diagrams"),
    setting("Markdown reading width", "Use shared width", "Full width", "Custom width"),
    setting("Markdown max width (px)"), setting("Tab width"), setting("Show whitespace"),
    ...settings([...Object.values(viewerColors), ...Object.values(mermaidColors)]),
  ],
  editor: [setting("Tab width"), setting("Show whitespace")],
  terminal: [
    setting("Resize step (rows)"), setting("Paste on right-click"),
    ...(windowsClient ? [setting("Automatically refresh environment variables")] : []),
  ],
};

const appearanceWindow = [
  setting("Color scheme", ...Object.values(builtInThemes)), setting("Base theme", ...Object.values(builtInThemes)),
  setting("Scheme to manage", "Manage custom color schemes"),
  setting("Main menu alignment", ...menuAlignmentTerms),
  ...settings(["New scheme", "Keep current fonts", "Scheme name", "Delete scheme", "Favorite light scheme",
    "Favorite dark scheme", "Show color scheme switcher in the title bar", "Show status bar", "Always show the main menu", "Alternating row backgrounds"]),
];

const panelModeControls = [
  setting("Name"),
  ...["Column types", "Column widths", "Status line column types", "Status line column widths"]
    .map((label) => setting(label, ...Object.values(panelFields))),
  ...settings(Object.values(panelNameOptions)),
];

const getFeatureControls = (id: FeaturePage) => {
  const { font, views } = featureOptions[id];
  return [...featureControls[id], ...fontControls(fontGroups[font].label),
    ...views.map((view) => setting(viewFonts[view].label, "zoom", "wheel", "font size")),
    ...surfaceControls(id === "filePanels" ? [] : optionSurfaces[id])];
};

const shortcutOptions = ["Shortcut scheme", "keymap", "bindings"] as const;
export function hasShortcutSettings(terms: readonly string[], git: boolean) {
  return matchesSettings(terms, [...(git ? ["Git"] : []), "Keyboard shortcuts", ...shortcutOptions]);
}

export function shortcutSettingAvailable(command: Command) {
  return windowsClient || !/^drive[A-Z]Sources$/.test(command);
}

export function matchesShortcutSetting(terms: readonly string[], command: Command, bindings: readonly string[]) {
  return matchesSettings(terms, [
    ...(command.startsWith("git") ? ["Git", "Keyboard shortcuts"] : []),
    commands[command].label, commandLabel(command), ...bindings, ...bindings.map(showShortcut),
  ]);
}

const pages: Page[] = [
  { id: "general", path: ["General"], controls: [
    setting("Language", ...Object.values(languages)), setting("Main menu position", ...menuAlignmentTerms),
    setting("Debug mode", "Diagnostic log"), setting("Version"),
  ] },
  { id: "profiles", path: ["Profiles"], controls: settings(["Current profile", "Save current setup as profile", "Duplicate profile"]) },
  { id: "computers", path: ["Computers"], controls: [
    setting("Pair nearby computers", "Find nearby computers", "Restore saved LAN pairings", "Retry LAN pairing access", "Paired computers", "Dirlume LAN", "Remote connection"),
    setting("Saved servers", "Dirlume server"), setting("Group code", "Dirlume LAN"), setting("Forget computer"), setting("This computer"),
  ] },
  { id: "gitColors", path: ["Git", "Status colors"], controls: [
    setting("Use status color overrides", "Git Changes"), ...settings(Object.values(gitStatusNames)), setting("Reset all status colors"),
  ] },
  ...(Object.keys(featureOptions) as FeaturePage[]).map((id) => ({ id, path: [featureOptions[id].label], controls: getFeatureControls(id) })),
  { id: "sortGroups", path: ["Sort groups"], controls: settings(["Use sort groups", "Filename mask", "Before unmatched items", "After unmatched items"]) },
  ...panelModeIds.map((id) => ({ id, path: ["Panel modes", panelModeNames[id]], controls: panelModeControls })),
  ...Object.entries(colorGroups).map(([id, group]) => ({
    id, path: ["Appearance", group.label], controls: [
      ...settings(Object.values(group.colors)),
      ...(id === "window" ? appearanceWindow : []),
      ...(id === "text" ? surfaceControls(optionSurfaces.text) : []),
      ...(id === "files" ? settings(["File extension groups", "File extension group", "Group name", "File extension", "Filename color", "Font family", "Add extension"]) : []),
      ...(id === "dialogs" ? [...fontControls(fontGroups.dialog.label), ...fontControls(fontGroups.options.label)] : []),
    ],
  })),
  { id: "fonts", path: ["Appearance", "Fonts"], controls: (["ui", "panel", "dialog", "options", "mono"] as const).flatMap((id) =>
    fontControls(fontGroups[id].label)) },
  { id: "viewFonts", path: ["Appearance", "View font sizes"], controls: Object.values(viewFonts).map(({ label }) => setting(label, "zoom", "wheel", "font size")) },
];
const pageById = new Map(pages.map((page) => [page.id, page]));

export function settingsSearchTerms(query: string) {
  const text = query.trim().toLocaleLowerCase();
  return text ? text.split(/\s+/) : [];
}

export function matchesSettingsPage(id: string, terms: readonly string[], ...extra: string[]) {
  const page = pageById.get(id);
  return !!page && matchesSettings(terms, [
    ...page.path, ...page.controls.flatMap(({ label, aliases }) => [label, ...aliases]), ...extra,
  ]);
}

export function searchSettings(query: string): SettingsMatch[] {
  const terms = settingsSearchTerms(query);
  if (!terms.length) throw new Error("Enter a settings search query.");
  const results = new Map<string, SettingsMatch>();
  function add(label: string, path: readonly string[]) {
    const match = { label: t(label), path: ["Options", ...path].map((part) => t(part)) };
    results.set(JSON.stringify(match), match);
  }
  for (const { path, controls } of pages) {
    for (const { label, aliases } of controls) {
      if (matchesSettings(terms, [...path, label, ...aliases])) add(label, path);
    }
  }
  for (const git of [false, true]) {
    const path = [...(git ? ["Git"] : []), "Keyboard shortcuts"];
    const matchesPage = hasShortcutSettings(terms, git);
    if (matchesPage) add("Shortcut scheme", path);
    for (const command of commandNames) {
      if (command.startsWith("git") === git && shortcutSettingAvailable(command) &&
          (matchesPage || matchesShortcutSetting(terms, command, defaultBindings[command]))) {
        add(commandLabel(command), path);
      }
    }
  }
  return [...results.values()];
}
