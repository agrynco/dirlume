import { HistoryField } from "./HistoryField";
import { t } from "./i18n";
import { Button } from "./Button";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  genericArguments, basePalette, baseThemes, builtInThemes, captureFonts, colorGroups, colorKeysForSurface, colorLabels, defaultFileTypeGroups, effectiveFontSize,
  fileAppearance, fileTypeColor, fileTypeIndex, fontGroups, inheritedFont, normalizeExtension,
  isAvailableFont, isHexColor, surfaceColors,
  maxFontSize, maxSchemeNameLength, mermaidColors, minFontSize, readSystemScheme, resolveAppearance, selectAppearance, systemTheme, useSystemTheme, viewerColors,
  type Color, type FileTypeGroup, type Font, type FontGroup, type Palette, type Scheme, type Surface,
} from "./appearance";
import { defaultTextTabWidth, maxMermaidScale, maxTextTabWidth, maxViewerContentWidth, minMermaidScale, minViewerContentWidth, type Preferences } from "./preferences";
import { api, describeError } from "./api";
import { ColorPicker } from "./ColorPicker";
import { Dialog } from "./Dialog";
import { FontFamilyField, type InstalledFonts } from "./FontFamilyField";
import { SchemeOptions } from "./SchemeOptions";
import { maxViewFontSize, minViewFontSize, viewFontKeys, viewFonts, type ViewFont } from "./viewFonts";
import { featureOptions, optionSurfaces } from "./featureOptions";
import { MenuAlignmentSetting } from "./MenuAlignmentSetting";
import { SettingSearchLabel } from "./SettingSearchLabel";
import { pickedSurface, type AppearancePick } from "./appearancePick";

export type AppearanceSection = keyof typeof colorGroups | "fonts";
const dialogFonts = ["dialog", "options"] as const;
const sharedFonts = ["ui", "panel", ...dialogFonts, "mono"] as const;
const terminalFont = (group: FontGroup) => group === "terminal" || group === "command";

export function ViewFontSettings({ preferences, onChange, views }: {
  preferences: Preferences;
  onChange: (value: Preferences) => void;
  views?: readonly ViewFont[];
}) {
  const { scheme } = resolveAppearance(preferences, useSystemTheme());
  function fields(keys: readonly ViewFont[]) {
    return keys.map((view) => {
      const { label, group } = viewFonts[view];
      const fallback = parseFloat(preferences.retainedFonts?.[`--${group}-size`] ?? "") || effectiveFontSize(scheme?.fonts, group);
      return <label className="view-font-setting" key={view}>
        <SettingSearchLabel label={label} aliases={["zoom", "wheel", "font size"]} />
        <FontSizeInput label={label} size={preferences.viewFontSizes[view]} fallback={fallback}
          min={minViewFontSize} max={maxViewFontSize}
          onChange={(size) => onChange({ ...preferences, viewFontSizes: { ...preferences.viewFontSizes, [view]: size } })} />
      </label>;
    });
  }
  if (views) return <div className="font-settings feature-font-sizes">
    <p className="appearance-hint">{t("Font sizes are in pixels. Clear a size to use the scheme default.")}</p>
    {fields(views)}
  </div>;
  return <div className="font-settings">
    <p className="appearance-hint">{t("Font sizes are in pixels. Clear a size to use the scheme default.")}</p>
    <fieldset className="view-font-group">
      <legend>{t("Appearance")}</legend>
      {fields(["ui", "dialog", "options", "compare"])}
    </fieldset>
    {Object.values(featureOptions).filter(({ views }) => views.length).map(({ label, views }) => (
      <fieldset className="view-font-group" key={label}>
        <legend>{t(label)}</legend>
        {fields(views)}
      </fieldset>
    ))}
    <fieldset className="view-font-group">
      <legend>{t("Terminal")}</legend>
      {fields(["terminal", "command"])}
    </fieldset>
  </div>;
}

export function AppearanceSettings({ section, preferences, onChange, fontGroup, views, selection }: {
  section: AppearanceSection;
  preferences: Preferences;
  onChange: (value: Preferences) => void;
  fontGroup?: FontGroup;
  views?: readonly ViewFont[];
  selection?: AppearancePick;
}) {
  const [managedId, setManagedId] = useState<string | null>(null);
  const schemeNameId = useId();
  const manageSchemeHint = useId();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const system = useSystemTheme();
  const [palette, setPalette] = useState<Palette>({});
  const [picker, setPicker] = useState<{ color: Color; label: string; initial: string; previous: Preferences; surface?: Surface } | null>(null);
  const [installed, setInstalled] = useState<InstalledFonts>(null);
  const [monospaced, setMonospaced] = useState<InstalledFonts>(null);
  const active = preferences.schemes.find(({ id }) => id === preferences.activeScheme);
  const { scheme: applied, theme } = resolveAppearance(preferences, system);
  const managed = preferences.schemes.find(({ id }) => id === managedId) ?? applied ?? preferences.schemes[0];
  const deleting = preferences.schemes.find(({ id }) => id === deleteId);
  const base = theme;
  const picked = selection && pickedSurface(selection);
  const surfaces: readonly Surface[] = selection ? picked ? [picked] : [] :
    fontGroup === "viewer" || fontGroup === "editor" || fontGroup === "terminal" ? optionSurfaces[fontGroup] :
      fontGroup === "compare" ? optionSurfaces.diff : [];
  const groups = surfaces.length ? [] : selection ? selection.font ? [selection.font] : [] :
    fontGroup ? [fontGroup] : section === "fonts" ? sharedFonts : section === "dialogs" ? dialogFonts : [];
  const showingFonts = groups.length > 0 || surfaces.length > 0;
  const showingTerminalFonts = surfaces.some(terminalFont) || groups.some(terminalFont);
  const colorSections = selection || section === "fonts" ? [] : section === "panels" && fontGroup === "panel" ? ["panels", "files"] as const : [section];

  useLayoutEffect(() => setPalette(basePalette(base, applied)), [base, applied]);

  useEffect(() => {
    if (!showingFonts && section !== "files") return;
    let current = true;
    const load = (setFonts: typeof setInstalled, monospaced = false) => {
      void api.installedFonts(monospaced).then(
        (families) => { if (current) setFonts({ families }); },
        (error: unknown) => { if (current) setFonts({ families: [], error: describeError(error) }); },
      );
    };
    load(setInstalled);
    if (showingTerminalFonts) load(setMonospaced, true);
    return () => { current = false; };
  }, [section, showingFonts, showingTerminalFonts]);

  function select(value: string) {
    onChange(selectAppearance(preferences, value));
  }

  function create({
    argumentStyles = applied?.argumentStyles, fonts = applied?.fonts ?? {}, colors = applied?.colors ?? {}, fileTypes = applied?.fileTypes,
    viewFontSizes = preferences.viewFontSizes, automaticName = true,
  }: { argumentStyles?: Scheme["argumentStyles"]; fonts?: Scheme["fonts"]; colors?: Palette; fileTypes?: FileTypeGroup[]; viewFontSizes?: Preferences["viewFontSizes"]; automaticName?: boolean } = {}) {
    let number = 1;
    while (preferences.schemes.some(({ id }) => id === `scheme-${number}`)) number++;
    const name = number === 1 ? t("Custom scheme") : t("Custom scheme {0}", number);
    const scheme: Scheme = {
      id: `scheme-${number}`, name, base, colors, argumentStyles, fonts: { ...fonts, options: fonts.options ?? {} }, fileTypes,
      documentHeaderUsesTheme: applied ? applied.documentHeaderUsesTheme : true,
      ...(automaticName ? { suggestedName: name } : {}),
    };
    setManagedId(scheme.id);
    onChange({ ...preferences, viewFontSizes, activeScheme: scheme.id, schemes: [...preferences.schemes, scheme] });
  }

  function update(scheme: Scheme, viewFontSizes = preferences.viewFontSizes) {
    const schemes = preferences.schemes.map((item) => item.id === scheme.id ? scheme : item);
    onChange({ ...preferences, viewFontSizes, schemes,
      systemLightScheme: readSystemScheme(preferences.systemLightScheme, schemes, "light"),
      systemDarkScheme: readSystemScheme(preferences.systemDarkScheme, schemes, "dark") });
  }

  function setFont(group: FontGroup, font?: Font) {
    const fonts = { ...applied?.fonts, [group]: group === "options" ? font ?? {} : font };
    const viewFontSizes = { ...preferences.viewFontSizes };
    for (const view of viewFontKeys) {
      const viewGroup = viewFonts[view].group;
      if (effectiveFontSize(applied?.fonts, viewGroup) !== effectiveFontSize(fonts, viewGroup)) delete viewFontSizes[view];
    }
    const scheme = Object.hasOwn(surfaceColors, group) ? applied : active;
    if (scheme) update({ ...scheme, fonts }, viewFontSizes);
    else create({ fonts, viewFontSizes });
  }

  function setColor(color: Color, value?: string, surface?: Surface) {
    const scheme = surface || color === "viewer-outside-bg" ? applied : active;
    if (scheme) update({ ...scheme, colors: { ...scheme.colors, [color]: value } });
    else if (value) create({ colors: { ...applied?.colors, [color]: value } });
  }

  function remove(scheme: Scheme) {
    if (resolveAppearance(preferences, systemTheme()).scheme?.id === scheme.id) return;
    const schemes = preferences.schemes.filter(({ id }) => id !== scheme.id);
    onChange({
      ...preferences, schemes,
      systemLightScheme: readSystemScheme(preferences.systemLightScheme, schemes, "light"),
      systemDarkScheme: readSystemScheme(preferences.systemDarkScheme, schemes, "dark"),
    });
    setDeleteId(null);
  }

  function colorFields(keys: readonly Color[], surface?: Surface) {
    return keys.map((color) => {
      const label = colorLabels[color];
      const value = palette[color] ?? (color === "editor-active-line" || color === "viewer-outside-bg" ? "" : "#000000");
      const control = <ColorField key={color} label={label} value={value} surface={surface}
        custom={Boolean((surface || color === "viewer-outside-bg" ? applied : active)?.colors[color])}
        onChange={(value) => setColor(color, value, surface)}
        onOpen={() => setPicker({ color, label, initial: value || "#000000", previous: preferences, surface })} />;
      const key = genericArguments.find(id => id === color);
      if (!key) return control;
      const style = applied?.argumentStyles?.[key] ?? { bold: false, italic: false };
      return <div key={key}>
        {control}
        <div className="dialog-actions">
          {(["bold", "italic"] as const).map(flag => <label className="field-checkbox" key={flag}>
            <input type="checkbox" checked={style[flag]} aria-label={t(label) + " " + t(flag === "bold" ? "Bold" : "Italic")}
              onChange={event => {
                const argumentStyles = { ...applied?.argumentStyles, [key]: { ...style, [flag]: event.target.checked } };
                if (active) update({ ...active, argumentStyles });
                else create({ argumentStyles });
              }} />
            {t(flag === "bold" ? "Bold" : "Italic")}
          </label>)}
        </div>
      </div>;
    });
  }

  return (
    <div className="dialog-body appearance-settings">
      {selection && !picked && <p className="appearance-hint">{t("Color and font settings on this page also affect elements that share them.")}</p>}
      {!selection && section === "window" && <>
        <div className="appearance-header">
          <label className="field"><SettingSearchLabel label="Color scheme" aliases={Object.values(builtInThemes)} />
            <select aria-label={t("Color scheme")} value={active ? `custom:${active.id}` : preferences.theme} onChange={(event) => select(event.target.value)}>
              <SchemeOptions schemes={preferences.schemes} />
            </select>
          </label>
          <Button type="button" className="appearance-button" onClick={() => create({ automaticName: false })}><Plus /> <SettingSearchLabel label="New scheme" /></Button>
        </div>
        <label className="field-checkbox">
          <SettingSearchLabel label="Keep current fonts" />
          <input type="checkbox" checked={preferences.retainedFonts !== undefined}
            onChange={({ target }) => onChange({ ...preferences, retainedFonts: target.checked ? captureFonts(theme, applied) : undefined })} />
        </label>
        <MenuAlignmentSetting label="Main menu alignment" value={preferences.mainMenuAlignment}
          onChange={(mainMenuAlignment) => onChange({ ...preferences, mainMenuAlignment })} />
        <label className="field-checkbox">
          <input type="checkbox" checked={preferences.showMainMenu}
            onChange={(event) => onChange({ ...preferences, showMainMenu: event.target.checked })} />
          <SettingSearchLabel label="Always show the main menu" />
        </label>
        <label className="field-checkbox">
          <SettingSearchLabel label="Show color scheme switcher in the title bar" />
          <input type="checkbox" checked={preferences.showTitlebarScheme}
            onChange={(event) => onChange({ ...preferences, showTitlebarScheme: event.target.checked })} />
        </label>
        <label className="field-checkbox">
          <input type="checkbox" checked={preferences.showStatusBar}
            onChange={(event) => onChange({ ...preferences, showStatusBar: event.target.checked })} />
          <SettingSearchLabel label="Show status bar" />
        </label>
        <label className="field-checkbox">
          <input type="checkbox" checked={preferences.alternatingRows}
            onChange={(event) => onChange({ ...preferences, alternatingRows: event.target.checked })} />
          <SettingSearchLabel label="Alternating row backgrounds" />
        </label>
        <div className="favorite-schemes">
          <label className="field"><SettingSearchLabel label="Favorite light scheme" />
            <select value={preferences.systemLightScheme} onChange={(event) => onChange({ ...preferences, systemLightScheme: event.target.value })}>
              <SchemeOptions schemes={preferences.schemes} mode="light" />
            </select>
          </label>
          <label className="field"><SettingSearchLabel label="Favorite dark scheme" />
            <select value={preferences.systemDarkScheme} onChange={(event) => onChange({ ...preferences, systemDarkScheme: event.target.value })}>
              <SchemeOptions schemes={preferences.schemes} mode="dark" />
            </select>
          </label>
        </div>
        {managed && <fieldset className="view-font-group scheme-management">
          <legend><SettingSearchLabel label="Manage custom color schemes" /></legend>
          <label className="field"><SettingSearchLabel label="Scheme to manage" aliases={preferences.schemes.map(({ name }) => name)} />
            <select aria-label={t("Scheme to manage")} aria-describedby={manageSchemeHint}
              value={managed.id} onChange={(event) => setManagedId(event.target.value)}>
              {preferences.schemes.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <p className="appearance-hint" id={manageSchemeHint}>
            {t("Choose a scheme here to edit it. To activate a scheme, select it in Color scheme above, then choose Apply.")}
          </p>
          <div className="scheme-name-setting">
            <label htmlFor={schemeNameId}><SettingSearchLabel label="Scheme name" /></label>
            <HistoryField id={schemeNameId} historyKey="appearance-scheme-name" type="text" value={managed.name}
              maxLength={maxSchemeNameLength} onValueChange={(name) => update({ ...managed, name })} />
            <Button type="button" className="icon-button appearance-button" aria-label={t("Delete scheme")}
              tooltip={t("Delete scheme")} disabled={managed.id === applied?.id} onClick={() => setDeleteId(managed.id)}>
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
          {managed.id === applied?.id && <p className="appearance-hint">{t("Switch to another color scheme before deleting this one.")}</p>}
          {active?.id === managed.id &&
            <label className="field"><SettingSearchLabel label="Base theme" aliases={baseThemes.map((theme) => builtInThemes[theme])} />
              <select aria-label={t("Base theme")} value={active.base}
                onChange={(event) => update({ ...active, base: event.target.value as Scheme["base"] })}>
                {baseThemes.map((item) => <option key={item} value={item}>{t(builtInThemes[item])}</option>)}
              </select>
            </label>}
        </fieldset>}
        {deleting && <Dialog title={t("Delete color scheme")} tone="warning" onClose={() => setDeleteId(null)} footer={<>
          <Button type="button" data-initial-focus onClick={() => setDeleteId(null)}>{t("Keep scheme")}</Button>
          <Button type="button" className="alert-confirm" disabled={deleting.id === applied?.id}
            onClick={() => remove(deleting)}>{t("Delete scheme")}</Button>
        </>}>
          <div className="dialog-body">
            <p>{t("Delete this color scheme?")} <strong>{deleting.name}</strong></p>
            {deleting.id === applied?.id && <p>{t("Switch to another color scheme before deleting this one.")}</p>}
          </div>
        </Dialog>}
      </>}
      {!(surfaces.length ? applied : active) && <p className="appearance-hint">{showingFonts ? t("Changing a font creates a custom scheme.") :
        t("Editing a color creates a custom scheme.")}</p>}
      {surfaces.map((surface) => {
        const surfaceViews = (selection ? selection.view ? [selection.view] : [] : views ?? []).filter((view) => viewFonts[view].group === surface);
        return <FontFields key={surface} group={surface} surface
          font={applied?.fonts[surface]} inherited={inheritedFont(applied, surface, installed?.error ? undefined : installed?.families)}
          installed={installed} monospaced={monospaced} disabled={!applied} onChange={(font) => setFont(surface, font)}>
          <div className="color-settings">{colorFields(colorKeysForSurface(surface), surface)}</div>
          {surfaceViews.length > 0 && <ViewFontSettings views={surfaceViews} preferences={preferences} onChange={onChange} />}
          {!selection && fontGroup === "viewer" && surface === "markdown" &&
            <MarkdownWidthSettings preferences={preferences} onChange={onChange} />}
        </FontFields>;
      })}
      {showingFonts && (
        <div className="font-settings">
          {groups.map((group) => <FontFields key={group} group={group}
            font={applied?.fonts[group]} inherited={inheritedFont(applied, group)} installed={installed}
            monospaced={monospaced} disabled={!active}
            onChange={(font) => setFont(group, font)}>
            {!!(selection?.view || views?.length) && <ViewFontSettings views={selection?.view ? [selection.view] : views}
              preferences={preferences} onChange={onChange} />}
          </FontFields>)}
        </div>
      )}
      {!selection && section === "files" && <FileTypeSettings groups={applied?.fileTypes ?? defaultFileTypeGroups}
        palette={palette} installed={installed} paneFont={applied?.fonts.panel?.family}
        onChange={(fileTypes) => active ? update({ ...active, fileTypes }) : create({ fileTypes })} />}
      {colorSections.map((colorSection) => (
        <div className="color-settings" key={colorSection}>
          {colorSections.length > 1 && <h4>{t(colorGroups[colorSection].label)}</h4>}
          {colorSections.length === 1 && colorSection === "text" && <h4>{t("Shared text colors")}</h4>}
          {colorFields(colorSection === "files" && section === "files" ? ["file-hidden", "file-system"] :
            Object.keys(colorGroups[colorSection].colors) as Color[])}
        </div>
      ))}
      {selection && !picked && <div className="color-settings">
        {colorFields(selection.colors)}
      </div>}
      {!selection && (fontGroup === "viewer" || fontGroup === "editor") &&
        <>
          <label className="setting"><SettingSearchLabel label="Tab width" />
            <OptionalNumberInput label={t("Tab width")} size={preferences.textTabWidth} fallback={String(defaultTextTabWidth)}
              min={1} max={maxTextTabWidth} onChange={(value) => onChange({ ...preferences, textTabWidth: value ?? defaultTextTabWidth })} />
          </label>
          <label className="setting"><SettingSearchLabel label="Show whitespace" />
            <input type="checkbox" checked={preferences.showTextWhitespace}
              onChange={(event) => onChange({ ...preferences, showTextWhitespace: event.target.checked })} />
          </label>
        </>}
      {!selection && fontGroup === "editor" && <fieldset className="view-font-group">
        <legend>{t("Code diagnostics")}</legend>
        <label className="field-checkbox"><input type="checkbox" checked={preferences.shellCheckEnabled}
          onChange={(event) => onChange({ ...preferences, shellCheckEnabled: event.target.checked })} />
          <SettingSearchLabel label="Enable ShellCheck" /></label>
        <label className="field-checkbox"><input type="checkbox" checked={preferences.roslynChecksEnabled}
          onChange={(event) => onChange({ ...preferences, roslynChecksEnabled: event.target.checked })} />
          <SettingSearchLabel label="Enable Roslyn diagnostics" /></label>
      </fieldset>}
      {!selection && fontGroup === "viewer" && <>
        <label className="setting"><SettingSearchLabel label="Show Viewer toolbar" />
          <input type="checkbox" checked={preferences.showViewerToolbar}
            onChange={(event) => onChange({ ...preferences, showViewerToolbar: event.target.checked })} />
        </label>
        <fieldset className="view-font-group reading-area-settings">
          <legend><SettingSearchLabel label="Reading area" /></legend>
          <label className="setting"><SettingSearchLabel label="Max width (px)" aliases={["Maximum content width (px)", "Full width"]} />
            <OptionalNumberInput label={t("Max width (px)")} size={preferences.viewerContentWidth} fallback={t("Full width")}
              min={minViewerContentWidth} max={maxViewerContentWidth}
              onChange={(viewerContentWidth) => onChange({ ...preferences, viewerContentWidth })} />
          </label>
          {colorFields(Object.keys(viewerColors) as Color[])}
        </fieldset>
        <fieldset className="view-font-group">
          <legend><SettingSearchLabel label="Mermaid diagrams" /></legend>
          <label className="setting"><SettingSearchLabel label="Default diagram scale (%)" />
            <OptionalNumberInput label={t("Default diagram scale (%)")} size={preferences.mermaidScale} fallback={t("Fit horizontally")}
              min={minMermaidScale} max={maxMermaidScale}
              onChange={(mermaidScale) => onChange({ ...preferences, mermaidScale })} />
          </label>
          {colorFields(Object.keys(mermaidColors) as Color[])}
        </fieldset>
      </>}
      {picker && <ColorPicker label={picker.label} initial={picker.initial}
        onChange={(value) => setColor(picker.color, value, picker.surface)} onCommit={() => setPicker(null)}
        onCancel={() => { onChange(picker.previous); setPicker(null); }} />}
    </div>
  );
}

function MarkdownWidthSettings({ preferences, onChange }: {
  preferences: Preferences;
  onChange: (next: Preferences) => void;
}) {
  const width = preferences.viewerMarkdownContentWidth;
  const mode = typeof width === "number" ? "custom" : width ?? "inherit";
  const setWidth = (viewerMarkdownContentWidth?: Preferences["viewerMarkdownContentWidth"]) =>
    onChange({ ...preferences, viewerMarkdownContentWidth });
  return <>
    <label className="setting">
      <SettingSearchLabel label="Markdown reading width" aliases={["Use shared width", "Full width", "Custom width"]} />
      <select aria-label={t("Markdown reading width")} value={mode} onChange={({ target }) =>
        setWidth(target.value === "custom" ? preferences.viewerContentWidth ?? 960 : target.value === "full" ? "full" : undefined)}>
        <option value="inherit">{t("Use shared width")}</option>
        <option value="full">{t("Full width")}</option>
        <option value="custom">{t("Custom width")}</option>
      </select>
    </label>
    {typeof width === "number" && <label className="setting">
      <SettingSearchLabel label="Markdown max width (px)" />
      <OptionalNumberInput label={t("Markdown max width (px)")} size={width} fallback=""
        min={minViewerContentWidth} max={maxViewerContentWidth} onChange={setWidth} />
    </label>}
  </>;
}

function FileTypeSettings({ groups, palette, installed, paneFont, onChange }: {
  groups: readonly FileTypeGroup[];
  palette: Palette;
  installed: InstalledFonts;
  paneFont?: string;
  onChange: (groups: FileTypeGroup[]) => void;
}) {
  const [selected, setSelected] = useState(groups[0]?.id ?? "");
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [extensionDraft, setExtensionDraft] = useState("");
  const [error, setError] = useState("");
  const [move, setMove] = useState<{ extension: string; owner: FileTypeGroup } | null>(null);
  const [picker, setPicker] = useState<{ initial: string; color: string } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const extensionHintId = useId();
  const group = groups.find(({ id }) => id === selected) ?? groups[0];
  const label = (group: FileTypeGroup) => t(group.name);
  const extension = normalizeExtension(extensionDraft);
  const owner = extension ? groups.find((item) => item.id !== group?.id && item.extensions.includes(extension)) : undefined;
  const extensionHint = owner ? t("{0} is already in the {1} group.", "." + extension, label(owner)) :
    group?.extensions.length === 0 ? t("Add an extension to apply this group's color and font.") : "";
  const update = (change: Partial<FileTypeGroup>) => onChange(groups.map((item) => item.id === group.id ? { ...item, ...change } : item));
  const ownColor = group && fileTypeColor(group);
  const color = group?.color ?? (ownColor ? palette[ownColor] : palette["panel-ink"]) ?? "#000000";
  const inherited = paneFont && isAvailableFont(paneFont, installed?.error ? undefined : installed?.families) ? paneFont : t("Current pane font");

  function select(id: string) {
    setSelected(id);
    setNameDraft(null);
    setExtensionDraft("");
    setError("");
  }

  function newGroup() {
    let number = 1;
    while (groups.some((group) => group.id === `file-type-${number}` || label(group) === t("File type {0}", number))) number++;
    const item = { id: `file-type-${number}`, name: t("File type {0}", number), extensions: [] };
    onChange([...groups, item]);
    select(item.id);
    requestAnimationFrame(() => nameInput.current?.select());
  }

  function commitName() {
    const name = nameDraft?.trim();
    if (!name || name === label(group)) { setNameDraft(null); return; }
    if (groups.some((item) => item.id !== group.id && label(item).toLowerCase() === name.toLowerCase())) {
      setError(t("A file type group already has that name."));
      return;
    }
    update({ name });
    setNameDraft(null);
    setError("");
  }

  function addExtension() {
    if (!extension) { setError(t("Enter a file extension.")); return; }
    if (group.extensions.includes(extension)) { setError(t("This extension is already in this group.")); return; }
    setError("");
    if (owner) setMove({ extension, owner });
    else {
      update({ extensions: [...group.extensions, extension] });
      setExtensionDraft("");
    }
  }

  function moveExtension() {
    if (!move) return;
    onChange(groups.map((item) => item.id === group.id ? { ...item, extensions: [...item.extensions, move.extension] } :
      item.id === move.owner.id ? { ...item, extensions: item.extensions.filter((extension) => extension !== move.extension) } : item));
    setMove(null);
    setExtensionDraft("");
    setError("");
  }

  const sample = group?.extensions[0] && `sample.${group.extensions[0]}`;
  const sampleStyle = sample ? fileAppearance({ name: sample }, fileTypeIndex(groups)) : undefined;
  return <fieldset className="file-type-settings">
    <legend><SettingSearchLabel label="File extension groups" /></legend>
    <div className="file-type-toolbar">
      <label className="field"><SettingSearchLabel label="File extension group" />
        <select aria-label={t("File extension group")} value={group?.id ?? ""} onChange={(event) => select(event.target.value)}>
          {groups.map((item) => <option key={item.id} value={item.id}>{label(item)}</option>)}
        </select>
      </label>
      <Button type="button" onClick={newGroup}><Plus aria-hidden="true" />{t("New group")}</Button>
    </div>
    {group && <>
      <label className="field"><SettingSearchLabel label="Group name" />
        <input ref={nameInput} aria-label={t("Group name")} maxLength={maxSchemeNameLength} value={nameDraft ?? label(group)}
          onChange={(event) => setNameDraft(event.target.value)} onBlur={commitName} onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            commitName();
          }} />
      </label>
      <div className="file-type-toolbar">
        <label className="field"><SettingSearchLabel label="File extension" />
          <input aria-label={t("File extension")} aria-describedby={extensionHint ? extensionHintId : undefined}
            placeholder=".svg" value={extensionDraft} onChange={(event) => { setExtensionDraft(event.target.value); setError(""); }}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addExtension(); } }} />
        </label>
        <Button type="button" disabled={!extensionDraft.trim()} onClick={addExtension}>
          {owner ? <ArrowRight aria-hidden="true" /> : <Plus aria-hidden="true" />}
          {t(owner ? "Move extension…" : "Add extension")}
        </Button>
      </div>
      {extensionHint && <p id={extensionHintId} className="appearance-hint" role="status">{extensionHint}</p>}
      {group.extensions.length > 0 && <div className="file-type-extensions" aria-label={t("File extensions")}>
        {group.extensions.map((extension) => <Button key={extension} type="button" aria-label={t("Remove extension {0}", "." + extension)}
          onClick={() => update({ extensions: group.extensions.filter((value) => value !== extension) })}>.{extension}<Trash2 aria-hidden="true" /></Button>)}
      </div>}
      <ColorField label="Filename color" value={color} custom={Boolean(group.color)} onChange={(color) => update({ color })}
        onOpen={() => setPicker({ color, initial: color })} />
      <div className="file-type-font">
        <FontFamilyField label="File type" value={group.family ?? ""} fallback={inherited} installed={installed} builtIn={false}
          onChange={(family) => update({ family: family || undefined })} />
        <Button type="button" className="icon-button" aria-label={t("Reset file type font")} disabled={!group.family}
          onClick={() => update({ family: undefined })}><RotateCcw aria-hidden="true" /></Button>
      </div>
      {sampleStyle && <output className="file-type-sample" aria-label={t("Filename preview")}
        style={{ color: picker?.color ?? sampleStyle.color ?? color,
          fontFamily: sampleStyle.family ? `${CSS.escape(sampleStyle.family)}, var(--panel-font)` : "var(--panel-font)" }}>{sample}</output>}
    </>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    {move && <Dialog title={t("Move extension")} onClose={() => setMove(null)} footer={<>
      <Button className="secondary" type="button" data-initial-focus onClick={() => setMove(null)}>{t("Cancel")}</Button>
      <Button type="button" className="primary" onClick={moveExtension}>{t("Move extension")}</Button>
    </>}><div className="dialog-body">{t("Move {0} from {1} to {2}?", "." + move.extension, label(move.owner), label(group))}</div></Dialog>}
    {picker && <ColorPicker label={t("Filename color")} initial={picker.initial}
      onChange={(color) => setPicker({ ...picker, color })} onCommit={() => { update({ color: picker.color }); setPicker(null); }}
      onCancel={() => setPicker(null)} />}
  </fieldset>;
}

function ColorField({ label, value, custom, surface, onChange, onOpen }: {
  label: string;
  value: string;
  custom: boolean;
  surface?: Surface;
  onChange: (value?: string) => void;
  onOpen: () => void;
}) {
  const [hex, setHex] = useState(value);
  // Finish resets and scheme changes before the field is painted or accepts another edit.
  useLayoutEffect(() => setHex(value), [value]);

  return (
    <div className="color-setting">
      <span><SettingSearchLabel label={label} aliases={surface ? [fontGroups[surface].label] : []} />
        {surface && <small className="appearance-value">{t(custom ? "Customized" : "Inherited")}</small>}
      </span>
      <Button type="button" className="color-swatch" aria-label={t("{0} color", t(label))} aria-haspopup="dialog"
        style={{ "--swatch": value || "transparent" } as CSSProperties} onClick={onOpen} />
      <HistoryField historyKey="appearance-hex" type="text" aria-label={t("{0} hex", t(label))} value={hex} maxLength={7} spellCheck={false}
        placeholder={value ? undefined : t(label === "Outside reading area background" ? "Inherited" : "No highlight")}
        onBlur={() => setHex(value)} onValueChange={(change) => {
          setHex(change);
          if (isHexColor(change)) onChange(change.toLowerCase());
        }} />
      <Button type="button" className="icon-button" aria-label={t("Reset {0}", t(label).toLocaleLowerCase())}
        tooltip={t("Reset color")} disabled={!custom} onClick={() => onChange()}><RotateCcw /></Button>
    </div>
  );
}

function FontFields({ group, font, inherited, installed, monospaced, disabled, surface, onChange, children }: {
  group: FontGroup;
  font: Font | undefined;
  inherited: Required<Font>;
  installed: InstalledFonts;
  monospaced: InstalledFonts;
  disabled: boolean;
  surface?: boolean;
  onChange: (value?: Font) => void;
  children?: ReactNode;
}) {
  const label = fontGroups[group].label;
  const unavailable = installed && !installed.error && Boolean(font?.family?.trim()) &&
    !isAvailableFont(font?.family?.trim(), installed.families);

  return (
    <fieldset className={surface ? "font-setting text-surface-settings" : "font-setting"}>
      <legend><SettingSearchLabel label={group === "compare" ? "Font and colors" : label} /></legend>
      <div className={surface ? "surface-font-family" : undefined}>
        <FontFamilyField label={label} value={font?.family ?? ""} fallback={t(inherited.family)}
          installed={terminalFont(group) ? monospaced : installed} limitHistoryToInstalled={terminalFont(group)} builtIn={disabled}
          onChange={(family) => onChange({ ...font, family: family || undefined })} />
        {surface && <>
          <Button type="button" className="icon-button" aria-label={t("Reset {0} font family", t(label).toLocaleLowerCase())}
            disabled={!font?.family} onClick={() => onChange({ ...font, family: undefined })}><RotateCcw /></Button>
          <small className="appearance-value">
            {unavailable ? t("Unavailable. Using {0}.", t(inherited.family)) : t(font?.family ? "Customized" : "Inherited")}
          </small>
        </>}
      </div>
      {group !== "terminal-empty" && <div className="font-size-controls">
          <label className="field font-size-field"><SettingSearchLabel label="Size (px)" aliases={["Font size", label]} />
          <FontSizeInput label={label} size={font?.size} fallback={inherited.size} min={minFontSize} max={maxFontSize}
            onChange={(size) => onChange({ ...font, size })} />
          {surface && <small className="appearance-value">{t(font?.size === undefined ? "Inherited" : "Customized")}</small>}
        </label>
        {surface ? <Button type="button" className="icon-button" aria-label={t("Reset {0} font size", t(label).toLocaleLowerCase())}
          disabled={font?.size === undefined} onClick={() => onChange({ ...font, size: undefined })}><RotateCcw /></Button> :
          <Button type="button" className="icon-button" aria-label={t("Reset {0} font", t(label).toLocaleLowerCase())}
          tooltip={t("Reset font")} disabled={disabled || (!font?.family && !font?.size)}
          onClick={() => onChange()}><RotateCcw /></Button>}
      </div>}
      {children}
    </fieldset>
  );
}

function FontSizeInput({ label, size, fallback, min, max, disabled, onChange }: {
  label: string;
  size?: number;
  fallback: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (size?: number) => void;
}) {
  return <OptionalNumberInput label={t("{0} font size", t(label))} size={size} fallback={String(fallback)}
    inherited={fallback} min={min} max={max} disabled={disabled} onChange={onChange} />;
}

export function OptionalNumberInput({ label, size, fallback, inherited, min, max, disabled, onChange }: {
  label: string;
  size?: number;
  fallback: string;
  inherited?: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (size?: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? String(size ?? inherited ?? "");

  return <input aria-label={label} type="number" min={min} max={max}
    value={value} placeholder={fallback} disabled={disabled} onBlur={() => setDraft(null)}
    onChange={(event) => {
      const { value, valueAsNumber, validity } = event.target;
      if (!validity.badInput && value && Number.isInteger(valueAsNumber) && valueAsNumber >= min && valueAsNumber <= max) {
        setDraft(null);
        onChange(valueAsNumber);
      } else {
        setDraft(value);
        if (!value && !validity.badInput) onChange();
      }
    }} />;
}
