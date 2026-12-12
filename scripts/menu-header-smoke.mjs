import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { closeToolWindow, openOptionsWindow } from "./tool-window-smoke.mjs";
import { openSourcePicker, openSourceSubmenu, pickSource, selectSourceRow } from "./pane-source-smoke-helpers.mjs";

const mainMenu = (page) => page.getByRole("menubar", { name: "Main menu", exact: true });

export async function revealMainMenu(page) {
  const bar = mainMenu(page);
  if (!await bar.isVisible()) {
    const pane = page.locator(".pane.active .file-list, .pane.active .process-table");
    if (await pane.isVisible() && !await page.evaluate(() => Boolean(document.activeElement?.closest(".app")))) {
      await pane.focus();
    }
    await page.keyboard.press("F9");
  }
  await bar.waitFor();
  return bar;
}

export async function openMainMenu(page, name) {
  const bar = await revealMainMenu(page);
  const dropdown = bar.getByRole("menu", { name, exact: true });
  if (!await dropdown.isVisible()) await bar.getByRole("menuitem", { name, exact: true }).click();
  await dropdown.waitFor();
  return dropdown;
}

export async function openCommandTools(page) {
  const commands = await openMainMenu(page, "Commands");
  const tools = mainMenu(page).getByRole("menu", { name: "Tools", exact: true });
  if (!await tools.isVisible()) await commands.getByRole("menuitem", { name: "Tools", exact: true }).click();
  await tools.waitFor();
  return tools;
}

export function blankMenuHeaderPoint(menubar) {
  return menubar.evaluate((bar) => {
    const bounds = bar.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2;
    for (let x = bounds.left + 2; x < bounds.right - 2; x += 3) {
      if (document.elementFromPoint(x, y) === bar) return { x, y };
    }
    throw new Error("The menu header has no blank area.");
  });
}

async function openMenuOptions(page) {
  await page.getByRole("button", { name: "Options", exact: true }).click();
  return selectWindowSettings(page);
}

async function selectWindowSettings(page) {
  const options = page.getByRole("dialog", { name: "Options", exact: true });
  await options.getByRole("searchbox", { name: "Search settings", exact: true }).fill("menu");
  await options.getByRole("button", { name: "Window", exact: true }).click();
  return options;
}

const menuPreference = (options) => options.getByRole("checkbox", { name: "Always show the main menu", exact: true });

async function assertTitlebarMenu(titleMenu, position, visible) {
  const layout = await titleMenu.evaluate((menu) => {
    const strip = menu.firstElementChild;
    const barBounds = menu.getBoundingClientRect();
    const stripBounds = strip.getBoundingClientRect();
    const style = getComputedStyle(strip);
    const before = getComputedStyle(menu, "::before");
    const after = getComputedStyle(menu, "::after");
    return {
      border: style.borderTopWidth,
      background: style.backgroundColor,
      left: stripBounds.left - barBounds.left,
      right: barBounds.right - stripBounds.right,
      separators: [before, after].map((side) => side.content === "none" ? null : {
        width: Number.parseFloat(side.width),
        space: Number.parseFloat(side.width) + Number.parseFloat(side.marginLeft) + Number.parseFloat(side.marginRight),
        color: side.backgroundColor,
      }),
      line: getComputedStyle(menu.parentElement).borderBottomColor,
    };
  });
  assert.equal(layout.border, "0px");
  assert.equal(layout.background, "rgba(0, 0, 0, 0)");
  const [before, after] = layout.separators;
  assert.equal(Boolean(before), visible && position === "left");
  assert.equal(Boolean(after), visible && position === "right");
  if (!visible) return;
  const separator = before ?? after;
  if (separator) {
    assert.equal(separator.width, 1);
    assert.equal(separator.color, layout.line);
    assert.ok(Math.abs(layout[position] - separator.space) <= 1, position);
  } else {
    assert.ok(Math.abs(layout.left - layout.right) <= 1, position);
  }
}

async function checkMenuPreference(page) {
  const bar = mainMenu(page);
  const titleMenu = page.locator(".topbar > .main-menu");
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  await bar.waitFor();
  await page.evaluate(() => {
    const key = "dirlume.preferences.v1";
    localStorage.setItem(key, JSON.stringify({ mainMenuAlignment: "center" }));
  });
  await page.reload();
  await bar.waitFor();
  assert.deepEqual(await bar.getByRole("menuitem").allTextContents(), ["Left", "Files", "Commands", "Options", "Right", "Help"]);
  for (const shortcut of ["F9", "Alt"]) {
    await list.focus();
    await page.keyboard.press(shortcut);
    assert.ok(await bar.evaluate((node) => node.contains(document.activeElement)));
    await page.keyboard.press("ArrowDown");
    const menu = bar.getByRole("menu");
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.ok(await list.evaluate((node) => node === document.activeElement));
    assert.ok(await bar.isVisible());
  }
  const dropdown = await openMainMenu(page, "Commands");
  const { x, y } = await blankMenuHeaderPoint(bar);
  await page.mouse.click(x, y);
  await dropdown.waitFor({ state: "hidden" });
  assert.ok(await bar.isVisible());
  await testCommandIcons(page);
  assert.ok(await bar.isVisible());

  const options = await openMenuOptions(page);
  const preference = menuPreference(options);
  const alignment = options.getByRole("combobox", { name: "Main menu alignment", exact: true });
  assert.equal(await preference.isChecked(), true);
  assert.ok(await alignment.evaluate((control) => control.closest("label").nextElementSibling.querySelector('input[type="checkbox"]')?.checked));
  for (const position of ["left", "center", "right"]) {
    await alignment.selectOption(position);
    await options.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator(`.topbar[data-menu-position="${position}"]`).waitFor();
    await assertTitlebarMenu(titleMenu, position, true);
  }
  await preference.uncheck();
  assert.ok(await titleMenu.isVisible());
  await options.getByRole("button", { name: "Close dialog", exact: true }).click();
  await bar.waitFor();

  await openMenuOptions(page);
  assert.equal(await preference.isChecked(), true);
  await preference.uncheck();
  await options.getByRole("button", { name: "Apply", exact: true }).click();
  await titleMenu.waitFor({ state: "hidden" });
  await preference.check();
  await options.getByRole("button", { name: "Done", exact: true }).click();
  await bar.waitFor();
  await openMenuOptions(page);
  await preference.uncheck();
  await options.getByRole("button", { name: "Done", exact: true }).click();
  await page.reload();
  await titleMenu.waitFor({ state: "hidden" });
}

async function checkClassicTitlebar(page) {
  const sage = { id: "sage", name: "Sage Contrast fixture", base: "light", colors: {
    "titlebar-bg": "#cad9ce", "dialog-bg": "#e2eae2", accent: "#125743", line: "#678576",
  } };
  const titleMenu = page.locator(".topbar > .main-menu");
  const bar = mainMenu(page);
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  for (const theme of ["light", "dark"]) {
    for (const position of ["left", "center", "right"]) {
      await page.evaluate(({ theme, sage, position }) => {
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme, schemes: [sage],
          activeScheme: theme === "light" ? sage.id : null, mainMenuAlignment: position, showMainMenu: false }));
      }, { theme, sage, position });
      await page.reload();
      await page.locator(`html[data-theme="${theme}"] .topbar[data-menu-position="${position}"] .main-menu[hidden]`).waitFor({ state: "attached" });
      await assertTitlebarMenu(titleMenu, position, false);
      await list.focus();
      await page.keyboard.press("F9");
      await bar.waitFor();
      await assertTitlebarMenu(titleMenu, position, true);

      const commands = bar.getByRole("menuitem", { name: "Commands", exact: true });
      await commands.click();
      await bar.getByRole("menu", { name: "Commands", exact: true }).waitFor();
      assert.deepEqual(await commands.evaluate((button) => {
        const style = getComputedStyle(button);
        return [style.textDecorationLine, style.textDecorationThickness, style.backgroundColor];
      }), ["underline", "2px", "rgba(0, 0, 0, 0)"]);
      const help = bar.getByRole("menuitem", { name: "Help", exact: true });
      assert.equal(await help.evaluate((button) => getComputedStyle(button).textDecorationLine), "none");
      await page.keyboard.press("Escape");
      await titleMenu.waitFor({ state: "hidden" });
      await assertTitlebarMenu(titleMenu, position, false);
      assert.ok(await list.evaluate((node) => node === document.activeElement));
    }
  }
  console.log("Verified the integrated menu and temporary reveal for left, center and right alignment in Sage Contrast and Dark.");
}

export async function testHeaderMenus(page, windows = false) {
  const bar = mainMenu(page);
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  const search = page.getByRole("button", { name: "Find files", exact: true });
  if (await bar.isVisible()) {
    const tool = windows ? await openOptionsWindow(page) : null;
    const options = tool ? await selectWindowSettings(tool) : await openMenuOptions(page);
    await menuPreference(options).uncheck();
    const done = options.getByRole("button", { name: "Done", exact: true });
    if (tool) await closeToolWindow(tool, () => done.click());
    else await done.click();
  }
  await bar.waitFor({ state: "hidden" });
  assert.equal(await connect.count(), 0);
  assert.equal(await search.isVisible(), true);
  await list.focus();
  await revealMainMenu(page);
  assert.deepEqual(await bar.getByRole("menuitem").allTextContents(), ["Left", "Files", "Commands", "Options", "Right", "Help"]);
  assert.equal(await bar.evaluate((node) => node.contains(document.activeElement)), true);
  await page.keyboard.press("ArrowDown");
  await bar.getByRole("menu", { name: "Left", exact: true }).waitFor();
  await page.keyboard.press("F9");
  await bar.waitFor({ state: "hidden" });
  assert.equal(await list.evaluate((element) => element === document.activeElement), true);
  for (const side of ["Right", "Left"]) {
    await openMainMenu(page, side);
    const { x, y } = await blankMenuHeaderPoint(bar);
    await page.mouse.click(x, y);
    await bar.waitFor({ state: "hidden" });
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await list.focus();
    await openMainMenu(page, side);
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "hidden" });
    assert.equal(await list.evaluate((element) => element === document.activeElement), true);
  }
  await page.keyboard.press("Alt");
  await bar.waitFor();
  await page.keyboard.press("Alt");
  await bar.waitFor({ state: "hidden" });

  if (windows) {
    const maximize = page.getByRole("button", { name: "Maximize window", exact: true });
    const restore = page.getByRole("button", { name: "Restore window", exact: true });
    const initiallyMaximized = await restore.isVisible();
    for (const next of initiallyMaximized ? [maximize, restore] : [restore, maximize]) {
      // Exercise Tauri's native double-click handler without starting a Windows move loop on the first down event.
      await page.locator(".topbar > .main-menu").dispatchEvent("mousedown", { button: 0, detail: 2, bubbles: true, cancelable: true });
      await next.waitFor();
    }
  }
  console.log("Verified the hidden menu, F9 and Alt toggles, Escape and focus restoration, and outside clicks" +
    (windows ? ", including Windows title bar maximize and restore." : "."));
}

async function checkShortcutColumn(menu, requireFlush = false) {
  const layout = await menu.evaluate((surface) => {
    const bounds = surface.getBoundingClientRect();
    const hints = [...surface.querySelectorAll(".menu-entry-shortcut")].map((hint) => hint.getBoundingClientRect());
    const right = hints[0]?.right ?? bounds.right;
    return {
      count: hints.length, trailing: bounds.right - right,
      aligned: hints.every((hint) => Math.abs(hint.right - right) < 1),
      fits: bounds.left >= 0 && bounds.right <= innerWidth + 1 && bounds.top >= 0 && bounds.bottom <= innerHeight + 1,
      separates: [...surface.querySelectorAll(".menu-entry, .main-menu-search")].every((row) => {
        const label = row.querySelector(".menu-entry-label, input");
        const hint = row.querySelector(".menu-entry-shortcut");
        return !hint || label.getBoundingClientRect().right <= hint.getBoundingClientRect().left + 1;
      }),
      indicator: surface.querySelector(".menu-entry-arrow")?.getBoundingClientRect().left ?? bounds.right,
      right,
      scrollbar: surface.offsetWidth - surface.clientWidth,
    };
  });
  assert.ok(layout.count > 0 && layout.aligned && layout.fits && layout.separates && layout.right <= layout.indicator + 1, JSON.stringify(layout));
  if (requireFlush) assert.ok(layout.trailing <= 16 + layout.scrollbar, JSON.stringify(layout));
}

async function testWorkspaceMenuIcons(page, names = ["Left", "Files", "Right", "Options"]) {
  const bar = page.locator(".topbar > .main-menu");
  const list = page.locator("#left-files");
  const actionIcons = await page.locator(".actionbar button[data-command]").evaluateAll((buttons) => buttons.map((button) => [
    button.querySelector("span")?.textContent, button.querySelector("svg")?.getAttribute("class"),
  ]));
  assert.ok(actionIcons.length > 0);
  const groupRows = [];
  for (const name of names) {
    await list.focus();
    if (!await bar.isVisible()) await page.keyboard.press("F9");
    await bar.getByRole("menuitem", { name, exact: true }).click();
    const menu = bar.getByRole("menu", { name, exact: true });
    await menu.waitFor();
    const rows = await menu.locator("[data-menu-item]").evaluateAll((items) => items.map((item) => {
      const icon = item.querySelector(".menu-entry-icon");
      const label = item.querySelector(".menu-entry-label");
      const labelBounds = label.getBoundingClientRect();
      const check = item.querySelector(".menu-entry-check");
      return {
        text: label.textContent, icon: icon?.querySelector("svg")?.getAttribute("class"),
        hidden: icon?.getAttribute("aria-hidden"), extraFocus: !!icon?.querySelector("[tabindex]"),
        iconX: icon?.getBoundingClientRect().left, gap: labelBounds.left - (icon?.getBoundingClientRect().right ?? labelBounds.left),
        labelX: labelBounds.left, fits: item.scrollWidth <= item.clientWidth,
        checked: item.getAttribute("aria-checked") === "true", separateCheck: !check || check.getBoundingClientRect().left >= labelBounds.right - 1,
      };
    }));
    assert.ok(rows.length >= 2 && rows.every((row) => row.icon && row.hidden === "true" && !row.extraFocus &&
      row.gap >= 4 && row.fits && row.separateCheck), JSON.stringify({ name, rows }));
    assert.equal(new Set(rows.map(({ iconX }) => iconX)).size, 1);
    assert.equal(new Set(rows.map(({ labelX }) => labelX)).size, 1);
    if (await menu.locator("kbd").count()) await checkShortcutColumn(menu);
    const first = menu.locator('[data-menu-item="0"]');
    await first.press("ArrowDown");
    assert.equal(await menu.locator('[data-menu-item="1"]').evaluate((row) => document.activeElement === row), true);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.id === "left-files");
    assert.equal(await list.evaluate((element) => element === document.activeElement), true);
    groupRows.push(rows);
  }
  const [left, files, right, options] = groupRows;
  assert.deepEqual(left.map(({ text, icon }) => [text, icon]), right.map(({ text, icon }) => [text, icon]));
  assert.ok(left.some(({ checked }) => checked) && right.some(({ checked }) => checked));
  assert.equal(options.length, 2);
  for (const [text, icon] of actionIcons) assert.equal(files.find((row) => row.text === text)?.icon, icon, text);
}

export async function testCommandIcons(page, native = false) {
  const files = page.getByRole("listbox", { name: "left files", exact: true });
  await files.focus();
  const commands = await openMainMenu(page, "Commands");
  const rows = await commands.locator("[data-menu-item]").evaluateAll((items) => items.map((item) => {
    const icon = item.querySelector(".menu-entry-icon");
    return {
      hidden: icon?.getAttribute("aria-hidden"),
      iconX: icon?.getBoundingClientRect().left,
      iconRight: icon?.getBoundingClientRect().right,
      labelX: item.querySelector(".menu-entry-label")?.getBoundingClientRect().left,
      fits: item.scrollWidth <= item.clientWidth,
    };
  }));
  assert.equal(await commands.getByRole("menuitem", { name: "Connect", exact: true }).count(), 0);
  assert.ok(rows.every((row) => row.hidden === "true" && row.fits), JSON.stringify(rows));
  assert.equal(new Set(rows.map(({ iconX }) => iconX)).size, 1);
  assert.equal(new Set(rows.map(({ labelX }) => labelX)).size, 1);
  assert.ok(rows.every(({ iconRight, labelX }) => labelX - iconRight >= 4),
    JSON.stringify(rows[0]));
  assert.deepEqual(await commands.locator(".menu-entry-label").allTextContents(),
    ["Find files", "Folder shortcuts", "File bookmarks", "Quick View", "Toggle terminal", "Tools"]);
  const toolsTrigger = commands.getByRole("menuitem", { name: "Tools", exact: true });
  const tools = mainMenu(page).getByRole("menu", { name: "Tools", exact: true });
  await toolsTrigger.press("ArrowRight");
  await tools.waitFor();
  await checkShortcutColumn(tools, true);
  assert.deepEqual(await tools.locator(".menu-entry-label").allTextContents(), [
    "Git View", "Git Changes", "Compare files", "Compare folders", "Analyze space", "Environment variables", "Command history", "User Menu",
    ...(native ? ["MCP server"] : []),
  ]);
  assert.ok(await tools.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const parent = element.previousElementSibling.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth + 1 &&
      bounds.top >= 0 && bounds.bottom <= innerHeight + 1 &&
      (bounds.right <= parent.left + 1 || bounds.left >= parent.right - 1);
  }));
  assert.ok(await tools.locator("[data-submenu-item='0']").evaluate((element) => element === document.activeElement));
  await page.keyboard.press("ArrowDown");
  assert.ok(await tools.locator("[data-submenu-item='1']").evaluate((element) => element === document.activeElement));
  for (const key of ["ArrowLeft", "Escape"]) {
    await page.keyboard.press(key);
    await tools.waitFor({ state: "hidden" });
    assert.ok(await toolsTrigger.evaluate((element) => element === document.activeElement));
    if (key === "ArrowLeft") await page.keyboard.press("Enter");
  }
  const bar = mainMenu(page);
  const search = bar.getByRole("searchbox", { name: "Find a command", exact: true });
  const searchDropdown = bar.locator(".main-menu-dropdown[data-searchable]");
  await checkShortcutColumn(searchDropdown);
  await search.fill("Quick View");
  await commands.getByRole("menuitemradio", { name: "Quick View", exact: true }).waitFor();
  await checkShortcutColumn(searchDropdown);
  await search.fill("");
  const originalViewport = page.viewportSize();
  if (originalViewport) {
    await page.setViewportSize({ width: 590, height: originalViewport.height });
    await page.evaluate(() => { document.documentElement.style.zoom = "1.2"; });
    await checkShortcutColumn(searchDropdown);
    await page.evaluate(() => document.documentElement.style.removeProperty("zoom"));
    await page.setViewportSize(originalViewport);
  }
  const moved = ["Copy full path", "Copy item names", "File operation history", "Undo file operation", "Redo file operation"];
  for (const name of [...moved, "User Menu", ...(native ? ["Check for updates", "MCP server"] : [])]) {
    await search.fill(name);
    await commands.getByRole("menuitem", { name, exact: true }).locator(".menu-entry-icon").waitFor();
    assert.equal(await tools.isVisible(), false);
  }
  const git = commands.getByRole("menuitemradio", { name: "Git View", exact: true });
  await search.fill("git changes");
  await commands.getByRole("menuitemradio", { name: "Git Changes", exact: true }).waitFor();
  await search.fill("git view");
  await page.keyboard.press("ArrowDown");
  assert.ok(await git.evaluate((item) => item.matches(":focus-visible")));
  await search.fill("");
  await openCommandTools(page);
  const environment = tools.getByRole("menuitemradio", { name: "Environment variables", exact: true });
  await environment.press("Enter");
  await commands.waitFor({ state: "hidden" });
  const variables = page.getByRole("listbox", { name: "Environment variables", exact: true });
  await variables.focus();
  await openCommandTools(page);
  assert.equal(await environment.getAttribute("aria-checked"), "true");
  assert.equal(await environment.locator(".menu-entry-icon").count(), 1);
  assert.equal(await environment.locator(".menu-entry-check").getAttribute("aria-hidden"), "true");
  const disabledGit = tools.getByRole("menuitemradio", { name: "Git View", exact: true });
  assert.equal(await disabledGit.getAttribute("aria-disabled"), "true");
  assert.ok(await disabledGit.evaluate((item) => {
    const style = getComputedStyle(item);
    const icon = item.querySelector(".menu-entry-icon");
    const label = item.querySelector(".menu-entry-label");
    return Number(style.opacity) < 1 && style.color === getComputedStyle(icon).color &&
      label.getBoundingClientRect().left - icon.getBoundingClientRect().right >= 4;
  }));
  await disabledGit.press("Enter");
  assert.ok(await commands.isVisible());
  await environment.click();
  await files.waitFor();
  assert.equal(await commands.isVisible(), false);
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  const fileMenu = await openMainMenu(page, "Files");
  await checkShortcutColumn(fileMenu, true);
  for (const name of moved) await fileMenu.getByRole("menuitem", { name, exact: true }).waitFor();
  if (native) {
    const helpMenu = await openMainMenu(page, "Help");
    await helpMenu.getByRole("menuitem", { name: "Check for updates", exact: true }).waitFor();
  }
  const other = await openMainMenu(page, "Options");
  assert.equal(await other.locator(".menu-entry-icon").count(), 2);
  await page.keyboard.press("Escape");
}

async function checkWorkspaceCommands(page) {
  const left = page.locator("#left-files");
  const right = page.locator("#right-files");
  const search = mainMenu(page).getByRole("searchbox", { name: "Find a command", exact: true });
  const modifier = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  const openSearch = () => page.keyboard.press(`${modifier}+Shift+k`);
  await left.focus();
  await openSearch();
  await search.waitFor();
  assert.ok(await search.evaluate((input) => input === document.activeElement));
  const commands = mainMenu(page).getByRole("menu", { name: "Commands", exact: true });
  await search.fill("no-matching-command");
  await mainMenu(page).getByRole("status").getByText("No matching commands.").waitFor();
  assert.equal(await commands.locator("[data-menu-item]").count(), 0);
  await search.press("Escape");
  await search.waitFor({ state: "hidden" });
  assert.ok(await left.evaluate((list) => list === document.activeElement));

  await openSearch();
  await search.fill("switch pane");
  await search.press("ArrowDown");
  assert.equal(await commands.getByRole("menuitem", { name: "Switch pane", exact: true }).locator("kbd").textContent(), "Tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "right-files");

  const context = page.getByRole("menu", { name: "File actions", exact: true });
  const pane = (side) => page.getByRole("region", { name: `${side} pane`, exact: true });
  for (const [width, colorScheme] of [[1120, "light"], [650, "dark"]]) {
    await page.setViewportSize({ width, height: 730 });
    await page.emulateMedia({ colorScheme });
    for (const [side, list] of [["right", right], ["left", left]]) {
      for (const view of ["List", "Tree"]) {
        await pane(side).getByRole("button", { name: view, exact: true }).click();
        const row = list.locator('[data-tooltip="note.txt"]');
        await row.click();
        assert.equal(await row.getAttribute("data-current"), "true");
        assert.equal(await row.getByRole("button").count(), 0);
        assert.ok(await row.evaluate((node) => {
          const pane = node.closest(".pane");
          const columns = pane.querySelector(".file-column-grid");
          return getComputedStyle(columns).gridTemplateColumns === getComputedStyle(node.closest(".file-list-grid")).gridTemplateColumns;
        }));
      }
    }
  }
  await pane("left").evaluate((element) => element.style.setProperty("--view-font-size", "20px"));
  assert.ok(await left.evaluate((list) => list.scrollWidth <= list.clientWidth + 1));
  const copy = page.getByRole("dialog", { name: "Copy", exact: true });
  const checkCopy = async () => {
    await copy.getByText("note.txt", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await copy.waitFor({ state: "hidden" });
  };
  await left.press("Shift+F10");
  await context.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await checkCopy();
  await left.press("F5");
  await checkCopy();
  await page.locator('.actionbar [data-command="copy"]').click();
  await checkCopy();
  await pane("left").evaluate((element) => element.style.removeProperty("--view-font-size"));
  await page.setViewportSize({ width: 1120, height: 730 });
  await page.emulateMedia({ colorScheme: "light" });
  await pane("left").getByRole("button", { name: "List", exact: true }).click();
  const sources = await openSourcePicker(page, "right");
  await selectSourceRow(await openSourceSubmenu(sources, "Remote computers"), "Read-only fixture");
  const remote = right.locator('[data-tooltip="readonly.txt"]');
  await remote.click();
  assert.equal(await remote.getByRole("button").count(), 0);
  await openSearch();
  await search.fill("edit");
  assert.equal(await commands.getByRole("menuitem", { name: "Edit", exact: true }).getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Escape");
  await pickSource(await openSourcePicker(page, "right"), "Other pane location");
  console.log("Verified searchable commands, context menus, keyboard and action-bar commands, and rows without inline actions in both pane views.");
}

async function checkMenuBindings(page) {
  const bar = mainMenu(page);
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const options = page.getByRole("dialog", { name: "Options", exact: true });
  const openBindings = async () => {
    await button(page, "Options").click();
    await options.getByRole("searchbox", { name: "Search settings", exact: true }).fill("");
    await button(options, "Keyboard shortcuts").click();
  };
  const setMenuVisibility = async (alwaysShow) => {
    await openMenuOptions(page);
    await menuPreference(options).setChecked(alwaysShow);
    await button(options, "Done").click();
    await bar.waitFor({ state: alwaysShow ? "visible" : "hidden" });
  };
  const listFocused = () => list.evaluate((node) => node === document.activeElement);
  const mac = await page.evaluate(() => /Macintosh/.test(navigator.userAgent));
  const sequences = [
    ["Open main menu", "F9", mac ? "⌃⌥F9" : "Ctrl+Alt+F9", "Control+Alt+F9"],
    ["Open main menu (alternate)", "Alt", mac ? "⌃⌥F10" : "Ctrl+Alt+F10", "Control+Alt+F10"],
  ];
  await openBindings();
  for (const [name, old, , shortcut] of sequences) {
    await button(options, "Change " + old + " for " + name).click();
    await options.getByRole("textbox", { name: "New shortcut to replace " + old + " for " + name, exact: true }).press(shortcut);
  }
  await button(options, "Done").click();
  for (const alwaysShow of [false, true]) {
    await setMenuVisibility(alwaysShow);
    await list.focus();
    for (const [, old, , shortcut] of sequences) {
      await page.keyboard.press(old);
      assert.ok(await listFocused());
      assert.equal(await bar.isVisible(), alwaysShow);
      await page.keyboard.press(shortcut);
      await bar.waitFor();
      await page.keyboard.press("ArrowDown");
      await bar.getByRole("menu").waitFor();
      await page.keyboard.press(shortcut);
      await bar.getByRole("menu").waitFor({ state: "hidden" });
      assert.ok(await listFocused());
      assert.equal(await bar.isVisible(), alwaysShow);
    }
  }
  await openBindings();
  for (const [name, , label] of sequences) await button(options, "Remove " + label + " from " + name).click();
  await button(options, "Done").click();
  for (const alwaysShow of [true, false]) {
    await setMenuVisibility(alwaysShow);
    await list.focus();
    for (const [, , , shortcut] of sequences) {
      await page.keyboard.press(shortcut);
      assert.ok(await listFocused());
      assert.equal(await bar.isVisible(), alwaysShow);
    }
  }
  const originalSearch = mac ? "⌘⇧K" : "Ctrl+Shift+K";
  const customSearch = mac ? "⌘⇧F9" : "Ctrl+Shift+F9";
  const searchKey = mac ? "Meta+Shift+F9" : "Control+Shift+F9";
  const commandSearch = bar.getByRole("searchbox", { name: "Find a command", exact: true });
  await openBindings();
  await button(options, `Change ${originalSearch} for Open command search`).click();
  await options.getByRole("textbox", { name: `New shortcut to replace ${originalSearch} for Open command search`, exact: true }).press(searchKey);
  await button(options, "Done").click();
  await list.focus();
  await page.keyboard.press(searchKey);
  await commandSearch.waitFor();
  assert.equal(await bar.locator(".main-menu-search kbd").textContent(), customSearch);
  await checkShortcutColumn(bar.locator(".main-menu-dropdown[data-searchable]"));
  const toolsTrigger = bar.getByRole("menuitem", { name: "Tools", exact: true });
  const tools = await openCommandTools(page);
  await page.keyboard.press("Escape");
  await tools.waitFor({ state: "hidden" });
  assert.ok(await toolsTrigger.evaluate((item) => item === document.activeElement));
  await page.keyboard.press("Escape");
  await bar.waitFor({ state: "hidden" });
  assert.ok(await listFocused());
  await openBindings();
  await button(options, `Remove ${customSearch} from Open command search`).click();
  await button(options, "Done").click();
  await list.focus();
  await page.keyboard.press(searchKey);
  assert.ok(await listFocused());
  await setMenuVisibility(true);
  await openMainMenu(page, "Commands");
  assert.equal(await bar.locator(".main-menu-search kbd").count(), 0);
  await commandSearch.press("Escape");
}

async function checkNestedMenu(page) {
  const { build } = await import("vite");
  const output = await build({
    logLevel: "error",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { write: false, lib: { entry: "scripts/nested-menu-fixture.mjs", formats: ["iife"], name: "NestedMenuSmoke" } },
  });
  const bundle = Array.isArray(output) ? output[0] : output;
  await page.setContent('<button id="before">Before</button><div id="fixture"></div><p id="result"></p>');
  await page.addScriptTag({ content: bundle.output.find((output) => output.type === "chunk").code });
  const before = page.getByRole("button", { name: "Before", exact: true });
  const bar = mainMenu(page);
  await page.locator('[role="menubar"][hidden]').waitFor({ state: "attached" });
  async function openNested() {
    await before.focus();
    await page.keyboard.press("F9");
    await bar.waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await bar.getByRole("menu", { name: "More", exact: true }).waitFor();
    assert.equal(await bar.getByRole("menuitem", { name: "Run item", exact: true }).evaluate((node) => node === document.activeElement), true);
  }
  for (const key of ["Escape", "F9"]) {
    await openNested();
    await page.keyboard.press(key);
    await bar.waitFor({ state: "hidden" });
    assert.equal(await before.evaluate((node) => node === document.activeElement), true);
  }
  await openNested();
  await before.click();
  await bar.waitFor({ state: "hidden" });
  await openNested();
  await bar.getByRole("menuitem", { name: "Run item", exact: true }).click();
  await page.getByText("Item ran", { exact: true }).waitFor();
  await bar.waitFor({ state: "hidden" });
}

async function checkCommandTranslations(page) {
  await page.setViewportSize({ width: 530, height: 600 });
  for (const [language, commandsName, toolsName, searchName, commandName, names] of [
    ["uk", "Команди", "Інструменти", "Знайти команду", "Порівняти файли", ["Ліва", "Файли", "Права", "Налаштування"]],
    ["ru", "Команды", "Инструменты", "Найти команду", "Сравнить файлы", ["Левая", "Файлы", "Правая", "Настройки"]],
  ]) {
    await page.evaluate((language) => {
      const key = "dirlume.preferences.v1";
      const preferences = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...preferences, language, bindingDefaults: 9,
        activeShortcutScheme: "menu-layout", shortcutSchemes: [{ id: "menu-layout", name: "Menu layout",
          bindings: { compare: ["Ctrl+Alt+Shift+Backspace"] } }] }));
    }, language);
    await page.reload();
    const bar = page.getByRole("menubar").filter({ has: page.getByRole("menuitem", { name: commandsName, exact: true }) });
    await bar.getByRole("menuitem", { name: commandsName, exact: true }).click();
    const commands = bar.getByRole("menu", { name: commandsName, exact: true });
    await commands.getByRole("menuitem", { name: toolsName, exact: true }).click();
    const tools = bar.getByRole("menu", { name: toolsName, exact: true });
    const compare = tools.getByRole("menuitem", { name: commandName, exact: true });
    await compare.waitFor();
    assert.match(await compare.locator("kbd").textContent(), /Backspace|⌫/);
    await checkShortcutColumn(tools, true);
    await page.keyboard.press("Escape");
    await bar.getByRole("searchbox", { name: searchName, exact: true }).fill(commandName.toLocaleLowerCase());
    await commands.getByRole("menuitem", { name: commandName, exact: true }).waitFor();
    assert.equal(await tools.isVisible(), false);
    await testWorkspaceMenuIcons(page, names);
  }
}

export async function testBrowserHeader(userAgent) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ userAgent, viewport: { width: 1120, height: 730 } });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(() => {
      const home = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const entry = { name: "note.txt", directory: false, link: false, size: 4, modified: null };
      const remoteListing = { entries: [{ ...entry, name: "readonly.txt" }], omitted: 0 };
      localStorage.setItem("dirlume.remote-connections", JSON.stringify([
        { id: "readonly", kind: "server", label: "Read-only fixture", credential: "fixture-invitation" },
      ]));
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command) => {
          if (command === "locations") return [{ label: "Home", path: home }];
          if (command === "list_directory") return { path: home, parent: null, entries: [entry], omitted: 0 };
          if (command === "connect_saved_server") return { id: 6, share: "home", address: "Read-only fixture",
            origin: "https://fixture", writable: false, listing: remoteListing };
          if (command === "list_server") return remoteListing;
          if (command === "read_text") return { text: "Note", encoding: "utf8" };
          if (command === "file_icons") return [];
          return null;
        },
      };
    });
    await page.goto("http://dirlume.test/");
    await checkMenuPreference(page);
    await testHeaderMenus(page);
    await testWorkspaceMenuIcons(page);
    await testCommandIcons(page);
    await checkWorkspaceCommands(page);
    await page.setViewportSize({ width: 630, height: 600 });
    await page.emulateMedia({ colorScheme: "dark" });
    await testWorkspaceMenuIcons(page);
    await testCommandIcons(page);
    await page.setViewportSize({ width: 1120, height: 730 });
    await page.locator('#left-files [data-tooltip="note.txt"]').click();
    await page.keyboard.press("F3");
    await page.getByRole("menubar", { name: "Document menu", exact: true }).waitFor();
    await revealMainMenu(page);
    await page.keyboard.press("Escape");
    await mainMenu(page).waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.getByRole("listbox", { name: "left files", exact: true }).waitFor();
    await checkMenuBindings(page);
    await checkCommandTranslations(page);
    await checkClassicTitlebar(page);
    const nested = await browser.newPage();
    nested.setDefaultTimeout(8000);
    nested.on("pageerror", (error) => console.error(error));
    await checkNestedMenu(nested);
    console.log("Verified remapping, disabling, nested menu dismissal and activation, and localized command search.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testBrowserHeader();
