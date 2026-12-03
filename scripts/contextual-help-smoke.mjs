import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { hideComparisonOptions, showComparisonOptions } from "./tool-window-smoke.mjs";
import { openSourceSubmenu } from "./pane-source-smoke-helpers.mjs";

async function openFixture(browser, language = "en", userAgent) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, userAgent });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript((language) => {
    const root = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const file = { name: "note.txt", directory: false, link: false, hidden: false, size: 7, modified: null };
    localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ language }));
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations" || command === "user_folders") return [{ label: "Home", userFolder: true, path: root }, { label: "Downloads", userFolder: true, path: root + "/other" }];
        if (command === "list_directory") return { path: args.path, parent: null, entries: [file], omitted: 0 };
        if (command === "space_mount") return { path: root, share: false };
        if (command === "scan_local_space") {
          args.output.onmessage({ kind: "start", strategy: "walk" });
          args.output.onmessage({ kind: "batch", changes: [{ parent: 0, name: file.name, directory: false, size: 7, allocated: 4096 }] });
          await new Promise((resolve) => { window.finishContextScan = resolve; });
          args.output.onmessage({ kind: "batch", changes: [{ closed: 0 }] });
          args.output.onmessage({ kind: "finished" });
        }
        if (command === "file_icons") return [];
        if (command === "read_text") return { text: "A note\n", encoding: "utf8" };
        if (command === "open_terminal") return true;
        return null;
      },
    };
  }, language);
  await page.goto("http://dirlume.test/");
  await page.locator('#left-files [data-tooltip="note.txt"]').waitFor();
  return page;
}

function currentTopic(help, id) {
  return help.locator('.help-contents [aria-current="location"][href="#help-' + id + '"]');
}

async function openHelp(page, control, id, helpLabel = "Help") {
  await control.press("F1");
  const help = page.getByRole("dialog", { name: helpLabel, exact: true });
  await currentTopic(help, id).waitFor();
  return help;
}

async function closeHelp(page, help, previous) {
  await page.keyboard.press("Escape");
  await help.waitFor({ state: "hidden" });
  const control = await previous.elementHandle();
  try { await page.waitForFunction((node) => document.activeElement === node, control, { timeout: 8000 }); }
  finally { await control.dispose(); }
}

async function checkSearch(page, help, practice) {
  const field = help.getByRole("searchbox", { name: practice.label });
  const results = help.getByRole("region", { name: practice.results });
  const contents = help.locator(".help-contents").and(help.locator("nav"));
  const result = (topic) => results.locator(`a[href="#help-${topic}"]`);

  await page.keyboard.press(practice.key);
  assert.ok(await field.evaluate((node) => document.activeElement === node));
  await field.fill("no match [.*]");
  await results.getByRole("status").getByText(practice.empty).waitFor();
  assert.equal(await contents.isVisible(), false);
  await field.fill(practice.terminal.toUpperCase().replace(" ", "  "));
  assert.match(await result("terminal").innerText(), new RegExp(practice.terminal, "iu"));
  await result("terminal").press("Enter");
  const passage = help.locator("#help-terminal [data-help-match]");
  await passage.waitFor();
  assert.ok(await passage.evaluate((node) => {
    const reading = node.closest(".help-reading").getBoundingClientRect();
    const mark = node.querySelector("mark").getBoundingClientRect();
    return document.activeElement === node && mark.top >= reading.top && mark.top < reading.bottom;
  }));
  assert.equal(await result("terminal").getAttribute("aria-current"), "location");
  await help.getByRole("button", { name: practice.clear, exact: true }).click();
  await currentTopic(help, "terminal").waitFor({ state: "visible" });
  await field.fill(practice.jumps);
  await result("remote").click();
  await help.locator("#help-remote [data-help-match]").waitFor();
  assert.ok((await help.locator("#help-remote [data-help-match]").innerText()).includes(practice.jumps));
  await field.fill(practice.title);
  await result("remote").waitFor();
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await openFixture(browser);
  const files = page.locator("#left-files");
  const help = await openHelp(page, files, "files");
  await help.locator('.help-reading a[href="#help-operations"]').press("Enter");
  await currentTopic(help, "operations").waitFor();
  await help.locator('.help-reading a[href="#help-files"]').click();
  await currentTopic(help, "files").waitFor();
  await closeHelp(page, help, files);

  await files.locator('[data-tooltip="note.txt"]').click();
  await files.press("Shift+Delete");
  const deletion = page.getByRole("dialog", { name: "Delete permanently", exact: true });
  await deletion.locator('button:focus', { hasText: /^Cancel$/ }).waitFor();
  await page.keyboard.press("ArrowRight");
  await deletion.locator('button:focus', { hasText: /^Delete permanently$/ }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await deletion.locator('button:focus', { hasText: /^Cancel$/ }).waitFor();
  await page.keyboard.press("Enter");
  await deletion.waitFor({ state: "hidden" });

  await files.press("F7");
  const newFolder = page.getByRole("dialog", { name: "New folder", exact: true });
  const linkType = newFolder.getByRole("combobox", { name: "Link type" });
  const folderGaps = await linkType.evaluate((select) => {
    const field = select.closest("label");
    const bounds = field.getBoundingClientRect();
    return [bounds.top - field.previousElementSibling.getBoundingClientRect().bottom,
      field.nextElementSibling.getBoundingClientRect().top - bounds.bottom];
  });
  assert.ok(folderGaps.every((gap) => gap >= 8), `Expected spacing between folder controls, got ${folderGaps}px`);
  await page.keyboard.press("Escape");
  await newFolder.waitFor({ state: "hidden" });

  const drive = page.getByRole("button", { name: "Locations for left pane", exact: true });
  await drive.click();
  const picker = page.getByRole("group", { name: "Left pane sources", exact: true });
  const folders = await openSourceSubmenu(picker, "User folders");
  const source = folders.getByRole("button", { name: /^Downloads/ });
  await source.focus();
  await openHelp(page, source, "paneSources");
  await help.locator('.help-reading a[href="#help-remote"]').click();
  await currentTopic(help, "remote").waitFor();
  // Let the next Escape close the submenu before the help dialog's deferred focus callback runs.
  await page.evaluate(() => {
    const dialog = document.querySelector("dialog[data-context-help]");
    const frame = window.requestAnimationFrame;
    let deferred;
    window.requestAnimationFrame = (callback) => {
      if (dialog.open || deferred) return frame.call(window, callback);
      deferred = callback;
      return frame.call(window, () => {});
    };
    window.finishHelpFocus = () => {
      window.requestAnimationFrame = frame;
      if (!deferred) throw new Error("The Help focus callback was not scheduled.");
      return new Promise((done) => frame.call(window, (time) => { deferred(time); done(); }));
    };
  });
  await closeHelp(page, help, source);
  assert.equal(await picker.isVisible(), true);
  await page.keyboard.press("Escape");
  await folders.waitFor({ state: "hidden" });
  await page.evaluate(() => window.finishHelpFocus());
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-source-submenu") === "folders");
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });

  const breadcrumbs = page.locator("#left-path .address-breadcrumbs");
  await breadcrumbs.hover();
  await breadcrumbs.getByRole("button", { name: "Edit left path", exact: true }).click();
  const address = page.locator("#left-address");
  await address.fill("Unsubmitted draft");
  await openHelp(page, address, "paneAddress");
  await closeHelp(page, help, address);
  assert.equal(await address.inputValue(), "Unsubmitted draft");
  await address.press("Escape");

  await drive.hover();
  await page.getByRole("button", { name: "Find files", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Find files", exact: true });
  const mask = search.getByRole("textbox", { name: "File mask", exact: true });
  await mask.fill("note.txt");
  await mask.evaluate((input) => input.setSelectionRange(input.value.length, input.value.length));
  await page.keyboard.press("ArrowLeft");
  assert.equal(await mask.evaluate((input) => input.selectionStart), 7);
  await openHelp(page, mask, "search");
  await closeHelp(page, help, mask);
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });

  const compactTerminal = page.locator(".terminal-card[data-compact]:not([hidden]) .xterm-helper-textarea");
  await openHelp(page, compactTerminal, "terminal");
  await closeHelp(page, help, compactTerminal);

  for (const [key, topic] of [["F3", "viewer"], ["F4", "editor"]]) {
    await files.locator('[data-tooltip="note.txt"]').click();
    await files.press(key);
    const document = page.getByRole("region", { name: "note.txt", exact: true });
    const close = document.getByRole("button", { name: "Close document", exact: true });
    await openHelp(page, close, topic);
    if (topic === "editor") {
      await help.locator('.help-reading a[href="#help-viewer"]').click();
      await currentTopic(help, "viewer").waitFor();
    }
    await closeHelp(page, help, close);
    await close.click();
    await document.waitFor({ state: "hidden" });
  }

  await page.locator('#right-files [data-tooltip="note.txt"]').click();
  await files.locator('[data-tooltip="note.txt"]').click();
  await files.press("Shift+F11");
  const comparison = page.getByRole("dialog", { name: "Compare files", exact: true });
  await showComparisonOptions(comparison);
  const layout = comparison.getByRole("combobox", { name: "Layout", exact: true });
  await openHelp(page, layout, "compare");
  await closeHelp(page, help, layout);
  await hideComparisonOptions(comparison);
  await page.keyboard.press("Escape");
  await comparison.waitFor({ state: "hidden" });

  await page.getByRole("button", { name: "Options", exact: true }).click();
  const options = page.getByRole("dialog", { name: "Options", exact: true });
  const appearance = options.getByRole("button", { name: "Appearance", exact: true });
  await openHelp(page, appearance, "appearance");
  await help.locator('.help-reading a[href="#help-window"]').click();
  await currentTopic(help, "window").waitFor();
  await closeHelp(page, help, appearance);
  const shortcuts = options.getByRole("button", { name: "Keyboard shortcuts", exact: true });
  await shortcuts.click();
  await openHelp(page, shortcuts, "shortcuts");
  await closeHelp(page, help, shortcuts);
  const edit = options.getByRole("button", { name: "Change F1 for Help", exact: true });
  await edit.click();
  await options.getByRole("textbox", { name: "New shortcut to replace F1 for Help", exact: true }).press("Control+Shift+F1");
  await options.getByRole("button", { name: "Apply", exact: true }).click();
  await shortcuts.press("F1");
  assert.equal(await help.count(), 0);
  await shortcuts.press("Control+Shift+F1");
  await currentTopic(help, "shortcuts").waitFor();
  await closeHelp(page, help, shortcuts);
  const removal = process.platform === "darwin" ? "Remove ⌃⇧F1 from Help" : "Remove Ctrl+Shift+F1 from Help";
  await options.getByRole("button", { name: removal, exact: true }).click();
  await options.getByRole("button", { name: "Apply", exact: true }).click();
  await shortcuts.press("Control+Shift+F1");
  assert.equal(await help.count(), 0);
  await page.close();

  for (const [userAgent, sides] of [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", ["right", "left"]],
    ["Mozilla/5.0 (X11; Linux x86_64)", ["right"]],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", ["left"]],
  ]) {
    const workspace = await openFixture(browser, "en", userAgent);
    const guide = workspace.getByRole("dialog", { name: "Help", exact: true });
    for (const side of sides) {
      const other = side === "left" ? "right" : "left";
      const scanPane = workspace.locator(`#${side}-pane`);
      const files = workspace.locator(`#${other}-files`);
      const drive = workspace.getByRole("button", { name: `Locations for ${other} pane`, exact: true });
      const file = files.locator('[data-tooltip="note.txt"]');
      await file.click();
      await files.press("Insert");
      const marks = await files.locator(".marked").count();
      const selected = await files.getAttribute("aria-activedescendant");
      await scanPane.getByRole("button", { name: "Analyze space", exact: true }).click();
      const analyzer = workspace.getByRole("region", { name: "Space Analyzer", exact: true });
      const close = analyzer.getByRole("button", { name: "Close", exact: true });
      const tree = analyzer.getByRole("treegrid");
      const stop = analyzer.getByRole("button", { name: "Stop", exact: true });
      const sunburst = analyzer.getByRole("button", { name: "Sunburst", exact: true });
      const metric = analyzer.getByRole("combobox", { name: "Size metric", exact: true });
      await stop.waitFor();
      await drive.hover();
      await workspace.keyboard.press("F1");
      await currentTopic(guide, "paneSources").waitFor();
      await guide.getByText(`This control changes the source for the ${other} pane.`, { exact: true }).waitFor();
      await closeHelp(workspace, guide, tree);

      await analyzer.locator(".space-target").hover();
      await workspace.keyboard.press("F1");
      await currentTopic(guide, "spacePath").waitFor();
      assert.match(await guide.locator(".help-reading").innerText(), /current folder/);
      await closeHelp(workspace, guide, tree);

      await sunburst.focus();
      await drive.hover();
      await workspace.keyboard.press("Tab");
      assert.equal(await metric.evaluate((node) => node === document.activeElement), true);
      await workspace.keyboard.press("F1");
      await currentTopic(guide, "spaceMetric").waitFor();
      assert.match(await guide.locator(".help-reading").innerText(), /allocated storage/);
      await closeHelp(workspace, guide, metric);
      assert.equal(await stop.isVisible(), true);
      assert.equal(await files.locator(".marked").count(), marks);
      assert.equal(await files.getAttribute("aria-activedescendant"), selected);

      await openHelp(workspace, stop, "spaceActions");
      await workspace.evaluate(() => window.finishContextScan());
      await stop.waitFor({ state: "hidden" });
      await closeHelp(workspace, guide, analyzer.getByRole("treegrid"));
      await close.click();
    }
    await workspace.close();
  }

  for (const [language, helpLabel, operations] of [
    ["uk", "Довідка", "Операції з файлами"],
    ["ru", "Справка", "Операции с файлами"],
  ]) {
    const localized = await openFixture(browser, language);
    await localized.context().setOffline(true);
    const pane = localized.locator("#left-files");
    const guide = await openHelp(localized, pane, "files", helpLabel);
    const link = guide.locator('.help-reading a[href="#help-operations"]');
    assert.match(await link.innerText(), language === "uk" ? /елементів/ : /элементов/);
    await link.press("Enter");
    await currentTopic(guide, "operations").waitFor();
    assert.equal(await guide.locator("#help-operations h3").innerText(), operations);
    assert.equal(await localized.locator("html").getAttribute("lang"), language);
    await guide.locator('.help-contents a[href="#help-spaceAnalyzer"]').click();
    const metrics = guide.locator('.help-reading a[href="#help-spaceMetric"]');
    await metrics.click();
    await currentTopic(guide, "spaceMetric").waitFor();
    assert.match(await guide.locator(".help-reading").innerText(), language === "uk" ? /виділене сховище/ : /выделенное хранилище/);
    await closeHelp(localized, guide, pane);
    await localized.close();
  }
  for (const [language, platform, helpLabel, key, label, results, empty, clear, terminal, jumps, title] of [
    ["en", "Windows NT 10.0; Win64; x64", "Help", "Control+f", "Search Help", "Help search results",
      "No matching Help topics.", "Clear Help search", "Select All", "Jump hosts", "Remote connection"],
    ["uk", "X11; Linux x86_64", "Довідка", "Control+f", "Пошук у довідці", "Результати пошуку в довідці",
      "Відповідних тем довідки немає.", "Очистити пошук у довідці", "Вибрати все", "Проміжні SSH-сервери", "Віддалене підключення"],
    ["ru", "Macintosh; Intel Mac OS X 10_15_7", "Справка", "Meta+f", "Поиск по справке", "Результаты поиска по справке",
      "Подходящих тем справки нет.", "Очистить поиск по справке", "Выбрать всё", "Промежуточные SSH-серверы", "Удалённое подключение"],
  ]) {
    const offline = await openFixture(browser, language, `Mozilla/5.0 (${platform})`);
    await offline.context().setOffline(true);
    const files = offline.locator("#left-files");
    const guide = await openHelp(offline, files, "files", helpLabel);
    await checkSearch(offline, guide, { key, label, results, empty, clear, terminal, jumps, title });
    await closeHelp(offline, guide, files);
    await offline.close();
  }
  console.log("Verified pointer and keyboard Help in both panes, scan continuity, deferred focus, related links, three offline languages, and remappable F1.");
  console.log("Verified offline Help title and passage search, localized snippets, keyboard and pointer results, and focus restoration.");
} finally {
  await browser.close();
}
