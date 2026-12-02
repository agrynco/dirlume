import {
  baseThemes, builtInThemes, captureFonts, colorGroups, colorLabels, defaultFileTypeGroups, effectiveFontSize,
  fontGroups, fontKeys, isHexColor, maxFontFamilyLength, maxFontSize, maxSchemeNameLength, mermaidColors, minFontSize,
  readFileTypeGroups, readSystemScheme, resolveAppearance, schemeFits, selectAppearance, systemTheme, viewerColors,
  type Color, type Scheme,
} from "./appearance";
import { gitStatusNames, gitStatuses } from "./gitStatusColors";
import { t } from "./i18n";
import { panelFields, panelModeIds, panelModeNames, panelNameOptions, validPanelMode } from "./panelModes";
import {
  actionButtonWidths, maxMermaidScale, maxTextTabWidth, maxViewerContentWidth, menuPositions, minMermaidScale, minViewerContentWidth,
  panelLayouts, preferenceBindingVersion, preferenceDefinitions, type Preferences,
} from "./preferences";
import { maxViewFontSize, minViewFontSize, viewFontKeys, viewFonts } from "./viewFonts";

type Schema = Record<string, unknown>;
type Control = {
  id: string;
  label: string;
  path: readonly string[];
  value: unknown;
  schema: Schema;
  reset?: "default" | "inherit";
  apply: (settings: Preferences, value: unknown) => Preferences;
};

const windowPage = ["Appearance", "Window"];
const panelPage = ["Main File Panels"];
const viewerPage = ["Viewer"];
const terminalEmptyPage = ["Terminal", "Terminal empty state"];
const boolean = { type: "boolean" };
const colorSchema = { type: "string", pattern: "^#[a-fA-F0-9]{6}$" };
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const choices = (items: readonly string[]) => ({ type: "string", enum: items });
const fontFamily = { type: "string", minLength: 1, maxLength: maxFontFamilyLength };

function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const entries = Object.entries(a).filter(([, value]) => value !== undefined);
  return entries.length === Object.values(b).filter((value) => value !== undefined).length &&
    entries.every(([key, value]) => Object.hasOwn(b, key) && equalJson(value, (b as Record<string, unknown>)[key]));
}

function invalid(label: string): never {
  throw new Error(t("Invalid value for {0}.", t(label)));
}

function replaceScheme(preferences: Preferences, scheme: Scheme) {
  const schemes = preferences.schemes.map((item) => item.id === scheme.id ? scheme : item);
  return { ...preferences, schemes,
    systemLightScheme: readSystemScheme(preferences.systemLightScheme, schemes, "light"),
    systemDarkScheme: readSystemScheme(preferences.systemDarkScheme, schemes, "dark") };
}

function catalog(preferences: Preferences) {
  const controls: Control[] = [];
  function preference<K extends keyof Preferences>(id: K, label: string, path: readonly string[], schema: Schema, reset: Control["reset"] = "default") {
    controls.push({ id, label, path, schema, value: preferences[id], reset, apply: (current, value) => {
      const normalized = preferenceDefinitions[id].read(value === null ? undefined : value, (key) => current[key], preferenceBindingVersion);
      if (value !== null && !equalJson(value, normalized)) invalid(label);
      return { ...current, [id]: normalized };
    } });
  }

  function add(id: string, label: string, path: readonly string[], value: unknown, schema: Schema, apply: Control["apply"], reset?: Control["reset"]) {
    controls.push({ id, label, path, value, schema, apply, reset });
  }

  const allSchemes = [...Object.keys(builtInThemes), ...preferences.schemes.map(({ id }) => `custom:${id}`)];
  add("colorScheme", "Color scheme", windowPage, preferences.activeScheme ? `custom:${preferences.activeScheme}` : preferences.theme,
    choices(allSchemes), (current, value) => {
      if (value !== null && (typeof value !== "string" || !allSchemes.includes(value))) invalid("Color scheme");
      return selectAppearance(current, typeof value === "string" ? value : "system");
    }, "default");
  for (const mode of ["light", "dark"] as const) {
    preference(mode === "light" ? "systemLightScheme" : "systemDarkScheme", mode === "light" ? "Favorite light scheme" : "Favorite dark scheme",
      windowPage, choices([...baseThemes.filter((base) => schemeFits(base, mode)),
        ...preferences.schemes.filter(({ base }) => schemeFits(base, mode)).map(({ id }) => `custom:${id}`)]));
  }
  add("keepCurrentFonts", "Keep current fonts", windowPage, preferences.retainedFonts !== undefined, boolean, (current, value) => {
    if (value !== null && typeof value !== "boolean") invalid("Keep current fonts");
    const { theme, scheme } = resolveAppearance(current, systemTheme());
    return { ...current, retainedFonts: value ? current.retainedFonts ?? captureFonts(theme, scheme) : undefined };
  }, "default");
  preference("mainMenuAlignment", "Main menu alignment", windowPage, choices(Object.keys(menuPositions)));
  preference("showMainMenu", "Always show the main menu", windowPage, boolean);
  preference("showTitlebarScheme", "Show color scheme switcher in the title bar", windowPage, boolean);
  preference("alternatingRows", "Alternating row backgrounds", windowPage, boolean);
  preference("showStatusBar", "Show status bar", windowPage, boolean);
  preference("layout", "Panel layout", panelPage, choices(Object.keys(panelLayouts)));
  preference("actionButtonWidth", "Action button width", panelPage, choices(Object.keys(actionButtonWidths)));
  preference("hideActionButtonIcons", "Hide action button icons", panelPage, boolean);
  preference("showUserFolders", "Show User folders", panelPage, boolean);
  preference("hidden", "Show hidden files", panelPage, boolean);
  add("sortSettings.groups", "Sort groups", ["Sort groups"], preferences.sortSettings.groups, {
    type: "array", items: { type: "object", additionalProperties: false, required: ["mask", "position"],
      properties: { mask: { type: "string", minLength: 1 }, position: choices(["before", "after"]) } },
  }, (current, value) => {
    const sortSettings = preferenceDefinitions.sortSettings.read({ ...current.sortSettings, groups: value }, (key) => current[key], preferenceBindingVersion);
    if (value !== null && (!equalJson(value, sortSettings.groups) || sortSettings.groups.some((group) => Object.keys(group).length !== 2))) invalid("Sort groups");
    return { ...current, sortSettings };
  }, "default");
  preference("viewerContentWidth", "Max width (px)", viewerPage, integer(minViewerContentWidth, maxViewerContentWidth), "inherit");
  preference("viewerMarkdownContentWidth", "Markdown reading width", viewerPage,
    { anyOf: [choices(["full"]), integer(minViewerContentWidth, maxViewerContentWidth)] }, "inherit");
  preference("mermaidScale", "Default diagram scale (%)", viewerPage, integer(minMermaidScale, maxMermaidScale), "default");
  preference("textTabWidth", "Tab width", viewerPage, integer(1, maxTextTabWidth));
  preference("showTextWhitespace", "Show whitespace", viewerPage, boolean);

  for (const view of viewFontKeys) {
    const { label } = viewFonts[view];
    add(`viewFontSizes.${view}`, label, ["Appearance", "View font sizes"], preferences.viewFontSizes[view], integer(minViewFontSize, maxViewFontSize),
      (current, value) => {
        const sizes = { ...current.viewFontSizes, [view]: value };
        const checked = preferenceDefinitions.viewFontSizes.read(sizes, (key) => current[key], preferenceBindingVersion);
        if (value !== null && !equalJson(value, checked[view])) invalid(label);
        return { ...current, viewFontSizes: checked };
      }, "inherit");
  }

  preference("selectedPanelModes", "Panel mode", ["Panel modes"], {
    type: "object", additionalProperties: false, required: ["left", "right"], properties: { left: choices(panelModeIds), right: choices(panelModeIds) },
  });
  const column = { type: "object", additionalProperties: false, required: ["field", "width"],
    properties: { field: choices(Object.keys(panelFields)), width: { type: "string", pattern: "^(0|[1-9][0-9]{0,2}|([1-9][0-9]?|100)%)$" } } };
  for (const mode of panelModeIds) {
    const label = panelModeNames[mode];
    add(`panelModes.${mode}`, label, ["Panel modes", label], preferences.panelModes[mode], {
      type: "object", additionalProperties: false, required: Object.keys(preferences.panelModes[mode]),
      properties: { name: { type: "string" }, columnSizingVersion: { const: 1 }, list: { type: "array", items: column },
        status: { type: "array", items: column }, ...Object.fromEntries(Object.keys(panelNameOptions).map((key) => [key, boolean])) },
    }, (current, value) => {
      const checked = preferenceDefinitions.panelModes.read({ ...current.panelModes, [mode]: value }, (key) => current[key], preferenceBindingVersion);
      const selected = checked[mode];
      if (value !== null && (!equalJson(value, selected) || !validPanelMode(selected) ||
        [...selected.list, ...selected.status].some((column) => Object.keys(column).length !== 2))) invalid(label);
      return { ...current, panelModes: checked };
    }, "default");
  }

  const gitPath = ["Git", "Status colors"];
  add("gitStatusColors.enabled", "Use status color overrides", gitPath, preferences.gitStatusColors.enabled, boolean, (current, value) => {
    if (value !== null && typeof value !== "boolean") invalid("Use status color overrides");
    return { ...current, gitStatusColors: { ...current.gitStatusColors, enabled: value === true } };
  }, "default");
  for (const status of gitStatuses) {
    const label = gitStatusNames[status];
    add(`gitStatusColors.colors.${status}`, label, gitPath, preferences.gitStatusColors.colors[status], colorSchema,
      (current, value) => {
        if (value !== null && (typeof value !== "string" || !isHexColor(value))) invalid(label);
        const colors = { ...current.gitStatusColors.colors };
        if (typeof value === "string") colors[status] = value.toLowerCase();
        else delete colors[status];
        return { ...current, gitStatusColors: { ...current.gitStatusColors, colors } };
      }, "inherit");
  }

  for (const scheme of preferences.schemes) {
    const prefix = `schemes.${encodeURIComponent(scheme.id).replaceAll(".", "%2E")}`;
    function edit(id: string, label: string, path: readonly string[], value: unknown, schema: Schema,
      update: (scheme: Scheme, value: unknown, current: Preferences) => Scheme, reset?: Control["reset"]) {
      add(`${prefix}.${id}`, label, path, value, schema, (current, value) => {
        const previous = current.schemes.find(({ id }) => id === scheme.id)!;
        const next = update(previous, value, current);
        const result = replaceScheme(current, next);
        if (previous.fonts === next.fonts || resolveAppearance(current, systemTheme()).scheme?.id !== previous.id) return result;
        const sizes = { ...current.viewFontSizes };
        for (const view of viewFontKeys) {
          const group = viewFonts[view].group;
          if (effectiveFontSize(previous.fonts, group) !== effectiveFontSize(next.fonts, group)) delete sizes[view];
        }
        return { ...result, viewFontSizes: sizes };
      }, reset);
    }
    edit("name", "Scheme name", windowPage, scheme.name, { type: "string", minLength: 1, maxLength: maxSchemeNameLength }, (current, value, settings) => {
      const name = typeof value === "string" ? value.trim() : "";
      const key = name.toLocaleLowerCase();
      if (!name || name.length > maxSchemeNameLength || Object.values(builtInThemes).some((label) => label.toLocaleLowerCase() === key) ||
        settings.schemes.some(({ id, name }) => id !== current.id && name.toLocaleLowerCase() === key)) invalid("Scheme name");
      return { ...current, name };
    });
    edit("base", "Base theme", windowPage, scheme.base, choices(baseThemes), (current, value) => {
      const base = baseThemes.find((theme) => theme === value);
      if (!base) invalid("Base theme");
      return { ...current, base };
    });
    for (const [key, label] of Object.entries(colorLabels) as [Color, string][]) {
      const group = Object.values(colorGroups).find(({ colors }) => Object.hasOwn(colors, key));
      const path = key === "terminal-empty-ink" ? terminalEmptyPage : group ? ["Appearance", group.label] :
        Object.hasOwn(viewerColors, key) || Object.hasOwn(mermaidColors, key) ? viewerPage : ["Appearance", "Text tools"];
      edit(`colors.${key}`, label, path, scheme.colors[key], colorSchema, (current, value) => {
        if (value !== null && (typeof value !== "string" || !isHexColor(value))) invalid(label);
        const colors = { ...current.colors };
        if (typeof value === "string") colors[key] = value.toLowerCase();
        else delete colors[key];
        return { ...current, colors };
      }, "inherit");
    }
    for (const group of fontKeys) {
      const label = fontGroups[group].label;
      const path = group === "terminal-empty" ? terminalEmptyPage : ["Appearance", "Fonts", label];
      edit(`fonts.${group}.family`, "Font family", path, scheme.fonts[group]?.family, fontFamily, (current, value) => {
        const family = typeof value === "string" ? value.trim() : "";
        if (value !== null && (!family || family.length > maxFontFamilyLength)) invalid("Font family");
        return { ...current, fonts: { ...current.fonts, [group]: { ...current.fonts[group], family: family || undefined } } };
      }, "inherit");
      if (group === "terminal-empty") continue;
      edit(`fonts.${group}.size`, "Size (px)", path, scheme.fonts[group]?.size, integer(minFontSize, maxFontSize), (current, value) => {
        if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < minFontSize || value > maxFontSize)) invalid("Size (px)");
        return { ...current, fonts: { ...current.fonts, [group]: { ...current.fonts[group], size: value === null ? undefined : value as number } } };
      }, "inherit");
    }
    edit("fileTypes", "File extension groups", ["Appearance", "File types"], scheme.fileTypes, {
      type: "array", default: defaultFileTypeGroups, items: { type: "object", additionalProperties: false, required: ["id", "name", "extensions"], properties: {
        id: { type: "string" }, name: { type: "string", maxLength: maxSchemeNameLength },
        extensions: { type: "array", items: { type: "string" } }, color: colorSchema, family: fontFamily,
      } },
    }, (current, value) => {
      const fileTypes = readFileTypeGroups(value);
      if (value !== null && (!fileTypes || !equalJson(value, fileTypes))) invalid("File extension groups");
      return { ...current, fileTypes };
    }, "inherit");
  }
  return controls;
}

export function listVisualSettings(preferences: Preferences, prefix = "") {
  return catalog(preferences).filter(({ id }) => id.startsWith(prefix)).map(({ id, label, path, value, schema, reset }) => ({
    id, label: t(label), path: ["Options", ...path].map((part) => t(part)), value: value ?? null, schema, reset,
  }));
}

export function changeVisualSettings(preferences: Preferences, changes: unknown) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length) throw new Error(t("Choose visual settings to change."));
  const catalogById = new Map(catalog(preferences).map((entry) => [entry.id, entry]));
  let next = preferences;
  for (const [id, value] of Object.entries(changes)) {
    const setting = catalogById.get(id);
    if (!setting) throw new Error(t("Unknown visual setting: {0}", id));
    if (value === null && !setting.reset) invalid(setting.label);
    next = setting.apply(next, value);
  }
  return next;
}
