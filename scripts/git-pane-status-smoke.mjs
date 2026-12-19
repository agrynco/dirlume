import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { pickSource, sourcePicker } from "./pane-source-smoke-helpers.mjs";
import { openCommandTools } from "./menu-header-smoke.mjs";
import { checkChangeOutlines } from "./compare-layouts-smoke.mjs";

await import("./git-status-cache-smoke.mjs");
const browser = await chromium.launch({ channel: "chrome" });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

async function verifyComparisonPaths(page, dialog, paths) {
  const headers = dialog.locator(".comparison-head .comparison-path-label");
  const copy = button(dialog, "Copy file path");
  await copy.nth(1).waitFor();
  await page.waitForFunction((paths) => {
    const headings = [...document.querySelectorAll(".comparison-head .comparison-path-label")];
    return headings.length === paths.length && headings.every((header, index) => header.textContent === paths[index]);
  }, paths);
  assert.deepEqual(await headers.allTextContents(), paths);
  for (const [index, path] of paths.entries()) {
    assert.equal(await headers.nth(index).getAttribute("data-tooltip"), path);
    await page.evaluate(() => { window.fixture.copiedPath = null; });
    if (index === 0) await copy.nth(index).click();
    else await copy.nth(index).press("Enter");
    await page.waitForFunction((path) => window.fixture.copiedPath === path, path);
  }
}

async function verifyRepositoryReview(page, leftFiles, rightFiles) {
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
  const note = leftFiles.getByRole("option", { name: /^note ł\.txt/ });
  const selection = (files) => files.locator('[data-current="true"]').first().getAttribute("data-tooltip");
  const focusIs = (locator) => locator.evaluate((node) => node === document.activeElement);
  await rightFiles.getByRole("option", { name: /^note ł\.txt/ }).waitFor();
  const originalRight = await selection(rightFiles);
  await note.click();
  await leftFiles.press("Control+k");
  assert.equal(await review.getAttribute("data-pane-side"), "right");
  assert.equal(await selection(leftFiles), "note ł.txt");
  assert.equal(await rightFiles.isVisible(), false);
  const staged = review.getByRole("group", { name: "Staged", exact: true }).getByRole("treeitem", { name: /^note ł\.txt/ });
  const unstaged = review.getByRole("group", { name: "Unstaged", exact: true }).getByRole("treeitem", { name: /^note ł\.txt/ });
  const untracked = review.getByRole("group", { name: "Untracked", exact: true }).getByRole("treeitem", { name: /^fresh\.txt/ });
  await staged.waitFor();
  assert.equal(await focusIs(staged), true);
  await staged.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const unstagedFolder = review.getByRole("treeitem", { name: /^folder 1 file/ });
  await page.keyboard.press("ArrowDown");
  assert.equal(await focusIs(unstagedFolder), true);
  await unstagedFolder.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focusIs(unstaged), true);
  await unstaged.press("Control+d");
  await diff.locator(".diff-text").filter({ hasText: "Working line" }).waitFor();
  assert.equal(await diff.getByRole("combobox", { name: "Change to compare" }).inputValue(), "unstaged");
  await button(diff, "Close").click();
  await page.waitForFunction(() => document.activeElement?.closest('#right-git-changes') &&
    document.activeElement?.getAttribute('aria-selected') === 'true');
  assert.equal(await focusIs(unstaged), true);
  await page.evaluate(() => { window.fixture.reviewExtra = true; });
  await button(review, "Refresh").click();
  await review.getByRole("treeitem", { name: /^elsewhere\/added-after-refresh\.txt/ }).waitFor();
  assert.equal(await unstaged.getAttribute("aria-selected"), "true");
  await unstagedFolder.press("ArrowRight");
  await untracked.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show diff", exact: true }).click();
  await diff.getByText("Empty tree", { exact: true }).waitFor();
  await diff.locator(".diff-text").filter({ hasText: "Working line" }).waitFor();
  await button(diff, "Close").click();
  assert.equal(await untracked.getAttribute("aria-selected"), "true");
  await untracked.press("Escape");
  await rightFiles.waitFor();
  assert.equal(await selection(rightFiles), originalRight);
  await page.waitForFunction(() => document.activeElement?.id === "left-files");

  await button(page.locator("#right-pane"), "Locations for right pane").click();
  await pickSource(sourcePicker(page, "right"), "Home");
  await page.waitForFunction(() => document.getElementById("right-path")?.dataset.path === window.fixture.root);
  await rightFiles.getByRole("option", { name: /^folder/ }).dblclick();
  await page.waitForFunction(() => document.getElementById("right-path")?.dataset.path === window.fixture.nested);
  const nested = rightFiles.getByRole("option", { name: /^nested\.txt/ });
  const fileMenu = page.getByRole("menu", { name: "File actions", exact: true });
  const gitMenu = fileMenu.getByRole("menu", { name: "Git", exact: true });
  const viewport = page.viewportSize();
  // The menu closes on resize. Let the browser deliver the event before opening it.
  await page.evaluate(() => {
    window.gitMenuViewportChanged = false;
    window.addEventListener("resize", () => { window.gitMenuViewportChanged = true; }, { once: true });
  });
  await page.setViewportSize({ width: 540, height: 710 });
  await page.evaluate(() => document.documentElement.style.setProperty("--font-zoom-ui", "24px"));
  await page.waitForFunction(() => window.gitMenuViewportChanged && document.activeElement?.id === "right-files");
  await nested.evaluate((row) => row.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: innerWidth - 4, clientY: innerHeight - 4,
  })));
  await fileMenu.getByRole("menuitem", { name: "Git", exact: true }).press("ArrowRight");
  await gitMenu.getByRole("menuitem", { name: "Git Changes", exact: true }).waitFor();
  for (const menu of [fileMenu, gitMenu]) {
    const box = await menu.evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom, menu: element.getAttribute("aria-label"), style: element.getAttribute("style") };
    });
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= 540 && box.bottom <= 710, JSON.stringify(box));
  }
  assert.match(await gitMenu.getByRole("menuitem", { name: "Git Changes", exact: true }).locator("kbd").textContent(), /Ctrl\+K|⌃K/);
  await page.keyboard.press("ArrowLeft");
  await gitMenu.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.documentElement.style.removeProperty("--font-zoom-ui"));
  await page.setViewportSize(viewport);
  await nested.click({ button: "right" });
  await fileMenu.getByRole("menuitem", { name: "Git", exact: true }).hover();
  await fileMenu.getByRole("menuitem", { name: "Git Changes", exact: true }).click();
  assert.equal(await review.getAttribute("data-pane-side"), "left");
  await staged.waitFor();
  await review.getByRole("treeitem", { name: /^folder\/deleted\.txt/ }).waitFor();
  assert.equal(await selection(rightFiles), "nested.txt");
  await button(review, "Show diff").click();
  await diff.locator(".diff-text").filter({ hasText: "Committed line" }).waitFor();
  assert.equal(await diff.getByRole("combobox", { name: "Change to compare" }).inputValue(), "staged");
  await button(diff, "Close").click();
  for (const [error, message] of [["missingGit", "Git is unavailable. Install Git to review changes."],
    ["unreadable", "Could not read the Git repository."], ["notRepository", "This folder is outside a Git working tree."]]) {
    await page.evaluate((error) => { window.fixture.reviewError = error; }, error);
    await button(review, "Refresh").click();
    await review.getByRole("alert").filter({ hasText: message }).waitFor();
    await rightFiles.getByRole("option", { name: /^nested\.txt/ }).waitFor();
  }
  await page.evaluate(() => { window.fixture.reviewError = null; window.fixture.clean = true; });
  await button(review, "Refresh").click();
  await review.getByRole("status").filter({ hasText: "No changed paths." }).waitFor();
  assert.equal(await button(review, "Show diff").isDisabled(), true);
  await button(review, "Close Git Changes").click();
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
  assert.equal(await selection(leftFiles), "note ł.txt");
  assert.equal(await selection(rightFiles), "nested.txt");
  await page.evaluate(() => { window.fixture.reviewExtra = false; window.fixture.clean = false; });
}

async function verifyCollectionReview(page, leftFiles, rightFiles) {
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const rootFile = review.getByRole("treeitem", { name: /^fresh\.txt/ });
  const close = () => button(review, "Close Git Changes").click();
  for (const bindings of [["Alt+9"], []]) {
    await page.evaluate((gitChanges) => {
      const { root } = window.fixture;
      const reference = (id, name, path) => ({ id, name, kind: "reference", directory: true, origin: { kind: "local", path } });
      localStorage.setItem("dirlume.collections.v1", JSON.stringify([{ id: "repo", name: "Review", kind: "folder", children: [
        reference("nested", "folder", root), reference("missing", "missing", root),
        { id: "virtual", name: "Virtual folder", kind: "folder", children: [] },
      ] }]));
      const settings = JSON.parse(localStorage.getItem("dirlume.preferences.v1") ?? "{}");
      settings.shortcutSchemes = [{ id: "collection-review", name: "Collection review", bindings: { gitChanges } }];
      settings.activeShortcutScheme = "collection-review";
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify(settings));
    }, bindings);
    await page.reload();
    await button(page.locator("#left-pane"), "Locations for left pane").click();
    await pickSource(sourcePicker(page, "left"), "Collections");
    await leftFiles.getByRole("option", { name: "Review", exact: true }).dblclick();
    const nested = leftFiles.getByRole("option", { name: /^folder/ });
    await nested.click();
    await leftFiles.press("Control+k");
    assert.equal(await review.count(), 0);
    if (bindings.length) {
      await leftFiles.press("Alt+9");
      await rootFile.waitFor();
      assert.equal(await review.getAttribute("data-pane-side"), "right");
      await close();
      await rightFiles.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === "left-files");
      await leftFiles.getByRole("option", { name: "Virtual folder", exact: true }).click();
      await leftFiles.press("Alt+9");
      assert.equal(await review.count(), 0);
      await leftFiles.getByRole("option", { name: /^missing/ }).click();
      await leftFiles.press("Alt+9");
      await review.getByRole("alert").waitFor();
      assert.equal(await rootFile.count(), 0);
      await close();
    }
    await nested.click({ button: "right" });
    const fileMenu = page.getByRole("menu", { name: "File actions", exact: true });
    await fileMenu.getByRole("menuitem", { name: "Git", exact: true }).hover();
    await fileMenu.getByRole("menuitem", { name: "Git Changes", exact: true }).click();
    await rootFile.waitFor();
    await close();
  }
}

async function verifyLargeDiff(page, files) {
  await files.getByRole("option", { name: /^note ł\.txt/ }).click();
  await files.press("Control+k");
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const staged = review.getByRole("group", { name: "Staged", exact: true }).getByRole("treeitem", { name: /^note ł\.txt/ });
  const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
  const first = diff.locator('.diff-block[data-change="1"]').first();
  for (const mode of ["cancel", "sparse", "dense"]) {
    await page.evaluate((mode) => { window.fixture.sql = mode; }, mode);
    const start = Date.now();
    await staged.dblclick();
    if (mode === "cancel") {
      await page.waitForFunction(() => window.fixture.pendingComparison);
    } else {
      await first.waitFor();
      await first.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      console.log(`Git SQL ${mode}, 1048576 bytes, 65536 lines, first paint after open in ${Date.now() - start} ms`);
      assert.ok((await diff.locator(".diff-row").count()) <= 160);
      assert.match(await first.textContent(), /SELECT 7654321/);
      if (mode === "sparse") {
        assert.match(await first.textContent(), /32769/);
        await diff.getByRole("combobox", { name: "Change to compare" }).selectOption("unstaged");
        await diff.getByText("Working file", { exact: true }).waitFor();
        await diff.locator(".diff-half.added").filter({ hasText: "SELECT 1;" }).first().waitFor();
      } else {
        await button(diff, "Next").click();
        await diff.locator('.diff-block.current[data-change="2"]').waitFor();
        await button(diff, "Previous").click();
        await first.waitFor();
        await button(diff, "Next page").click();
        await diff.getByText(/^Page 2 of /).waitFor();
      }
    }
    await button(diff, "Close").click();
    await diff.waitFor({ state: "hidden" });
    if (mode === "cancel") await page.waitForFunction(() => window.fixture.cancelledComparison);
  }
  await page.evaluate(() => { window.fixture.sql = null; });
  await button(review, "Close Git Changes").click();
}

async function verifyDiffWrapping(page, files) {
  await page.evaluate(() => { window.fixture.longDiff = true; });
  await files.getByRole("option", { name: /^note ł\.txt/ }).click();
  await files.press("Control+k");
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const staged = review.getByRole("group", { name: "Staged", exact: true }).getByRole("treeitem", { name: /^note ł\.txt/ });
  const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
  const options = button(diff, "Options");
  const comparison = diff.getByLabel("File differences", { exact: true });
  const wrap = diff.getByRole("checkbox", { name: "Wrap long lines", exact: true });
  const layout = diff.getByRole("combobox", { name: "Layout", exact: true });
  const scroller = diff.getByRole("region", { name: "Scroll comparison horizontally", exact: true });
  const content = comparison.locator(".diff-line-content").filter({ hasText: "End of the line" });
  await staged.dblclick();
  await content.waitFor();
  await options.click();
  await layout.selectOption("side-by-side");
  const change = comparison.locator(".diff-block[data-change]").first();
  await checkChangeOutlines(change, ["left", "right"]);
  assert.ok(await wrap.isChecked());
  const wrappedHeight = (await content.boundingBox()).height;
  await wrap.uncheck();
  await scroller.waitFor();
  assert.equal(await comparison.getAttribute("data-wrap"), "false");
  assert.ok((await content.boundingBox()).height < wrappedHeight);
  const alignment = () => comparison.locator(".diff-row").first().evaluate((row) => {
    const left = row.querySelector('[data-diff-side="left"]').getBoundingClientRect();
    const right = row.querySelector('[data-diff-side="right"]').getBoundingClientRect();
    const connector = row.parentElement.querySelector(".diff-connector svg").getBoundingClientRect();
    return Math.abs(left.top - right.top) < 1 && Math.abs(left.bottom - right.bottom) < 1 &&
      Math.abs(left.right - connector.left) < 1 && Math.abs(right.left - connector.right) < 1;
  });
  assert.ok(await alignment());
  await scroller.evaluate((bar) => { bar.scrollLeft = bar.scrollWidth; });
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-wrap="false"]').style.getPropertyValue("--diff-scroll-x")) > 0);
  const tail = await content.evaluate((line) => {
    const lineBounds = line.getBoundingClientRect();
    const parent = line.parentElement.getBoundingClientRect();
    return lineBounds.right <= parent.right + 1 && lineBounds.right > parent.left;
  });
  assert.ok(tail);
  await checkChangeOutlines(change, ["left", "right"]);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 690, height: 520 });
  assert.ok(await alignment());
  await checkChangeOutlines(change, ["left", "right"]);
  await layout.selectOption("unified");
  assert.equal(await comparison.locator(".diff-change-outline, .diff-change-leader").count(), 0);
  assert.equal(await wrap.isChecked(), false);
  assert.equal(await comparison.getAttribute("data-wrap"), "false");
  assert.ok(await scroller.isVisible());
  await button(diff, "Close").click();
  await staged.dblclick();
  await content.waitFor();
  await options.click();
  assert.equal(await wrap.isChecked(), false);
  assert.equal(await layout.inputValue(), "unified");
  await wrap.check();
  await scroller.waitFor({ state: "hidden" });
  await layout.selectOption("side-by-side");
  await button(diff, "Close").click();
  await button(review, "Close Git Changes").click();
  await page.setViewportSize(viewport);
  await page.evaluate(() => { window.fixture.longDiff = false; });
}

async function verifyEnvironmentSwitch(page) {
  await button(page, "Options").click();
  const options = page.getByRole("dialog", { name: "Options", exact: true });
  await button(options, "Keyboard shortcuts").click();
  await button(options, "Add shortcut for Environment variables").click();
  await options.locator("[data-shortcut-capture]").press("Control+Alt+e");
  await button(options, "Done").click();
  await options.waitFor({ state: "hidden" });

  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  for (const side of ["left", "right"]) {
    const source = side === "left" ? "right" : "left";
    const files = page.locator("#" + source + "-files");
    const row = files.getByRole("option", { name: source === "left" ? /^note ł\.txt/ : /^nested\.txt/ });
    const folder = await page.locator("#" + source + "-path").getAttribute("data-path");
    for (const useShortcut of [false, true]) {
      await row.click();
      await page.locator("#" + source + "-pane.active").waitFor();
      await files.press("Control+k");
      await review.getByRole("treeitem").first().waitFor();
      assert.equal(await review.getAttribute("data-pane-side"), side);
      if (useShortcut) {
        await page.keyboard.press("Control+Alt+e");
      } else {
        const commands = await openCommandTools(page);
        const command = commands.getByRole("menuitemradio", { name: "Environment variables", exact: true });
        assert.ok(await command.isEnabled());
        await command.click();
      }
      const environment = page.locator(".environment-" + side);
      await environment.getByRole("option", { name: "Dirlume process environment", exact: true }).waitFor();
      await review.waitFor({ state: "hidden" });
      await page.waitForFunction((side) => document.activeElement?.id === side + "-environment", side);
      assert.ok(await row.isVisible());
      assert.equal(await row.getAttribute("data-current"), "true");
      assert.equal(await page.locator("#" + source + "-path").getAttribute("data-path"), folder);
      await button(environment, "Parent folder").click();
      await page.waitForFunction((side) => document.activeElement?.id === side + "-files", side);
    }
  }
}

async function verifyChangeTrees(page, leftFiles) {
  await page.evaluate(() => { window.fixture.reviewTree = true; });
  await leftFiles.press("Control+k");
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const tree = review.getByRole("tree", { name: "Changed paths", exact: true });
  const staged = tree.getByRole("group", { name: "Staged", exact: true });
  const unstaged = tree.getByRole("group", { name: "Unstaged", exact: true });
  const untracked = tree.getByRole("group", { name: "Untracked", exact: true });
  const controller = staged.getByRole("treeitem", { name: /^src\/Api\/Controllers\/same\.txt/ });
  const model = staged.getByRole("treeitem", { name: /^src\/Api\/Models\/same\.txt/ });
  const stagedFolder = staged.getByRole("treeitem", { name: "src/Api 3 files", exact: true });
  const unstagedFile = unstaged.getByRole("treeitem", { name: /^src\/Api\/Controllers\/same\.txt/ });
  const renamed = staged.getByRole("treeitem", { name: /^old\/before\.txt → src\/Api\/renamed\.txt/ });
  await stagedFolder.waitFor();
  assert.equal(await stagedFolder.getAttribute("aria-level"), "1");
  assert.equal(await staged.getByRole("treeitem", { name: "Controllers 1 file", exact: true }).getAttribute("aria-level"), "2");
  assert.equal(await controller.getAttribute("aria-level"), "3");
  const rootFile = staged.getByRole("treeitem", { name: /^note ł\.txt/ });
  assert.equal(await rootFile.getAttribute("aria-level"), "1");
  assert.equal(await controller.locator(".git-filename").textContent(), "same.txt");
  assert.equal(await model.locator(".git-filename").textContent(), "same.txt");
  assert.equal(await renamed.locator(".git-filename").getAttribute("title"), "old/before.txt → src/Api/renamed.txt");
  await unstaged.getByRole("treeitem", { name: "src/Api/Controllers 1 file", exact: true }).waitFor();
  await untracked.getByRole("treeitem", { name: "src/Api 1 file", exact: true }).waitFor();
  await controller.click();
  await controller.press("Shift+ArrowDown");
  assert.equal(await controller.getAttribute("aria-selected"), "true");
  assert.equal(await model.getAttribute("aria-selected"), "true");
  await stagedFolder.click();
  assert.equal(await stagedFolder.getAttribute("aria-expanded"), "false");
  assert.equal(await controller.count(), 0);
  assert.equal(await unstagedFile.isVisible(), true);
  assert.equal(await button(review, "Show diff").isDisabled(), true);
  await stagedFolder.press("ArrowRight");
  assert.equal(await controller.getAttribute("aria-selected"), "true");
  assert.equal(await model.getAttribute("aria-selected"), "true");
  await page.keyboard.press("ArrowRight");
  assert.equal(await staged.getByRole("treeitem", { name: "Controllers 1 file", exact: true })
    .evaluate((node) => node === document.activeElement), true);
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, width: 700 });
  const nestedName = await controller.locator(".git-filename").boundingBox();
  assert.ok(nestedName.width > 30);
  assert.ok(nestedName.x > (await rootFile.locator(".git-filename").boundingBox()).x + 6);
  assert.equal(await controller.locator("[data-git-group=staged]").textContent(), "SM");
  await page.setViewportSize(viewport);

  const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
  for (const [row, path, group] of [[model, "src/Api/Models/same.txt", "staged"], [unstagedFile, "src/Api/Controllers/same.txt", "unstaged"]]) {
    await row.dblclick();
    await page.waitForFunction((expected) => window.fixture.lastRead?.request.path === expected, path);
    await diff.locator(".diff-text").filter({ hasText: group === "staged" ? "Committed line" : "Working line" }).first().waitFor();
    if (group === "unstaged") assert.equal(await diff.getByRole("combobox", { name: "Change to compare" }).inputValue(), group);
    await button(diff, "Close").click();
  }
  await controller.click({ button: "right" });
  const context = page.getByRole("menu", { name: /^Git actions for/ });
  await context.getByRole("menuitem", { name: "Show diff", exact: true }).click();
  assert.equal(await diff.getByRole("combobox", { name: "Change to compare" }).inputValue(), "staged");
  await button(diff, "Close").click();
  await model.click({ button: "right" });
  await context.getByRole("menuitem", { name: "File actions", exact: true }).press("ArrowRight");
  await page.getByRole("menu", { name: "File actions" }).getByRole("menuitem", { name: "Copy files to clipboard", exact: true }).click();
  await page.waitForFunction(() => window.fixture.copiedReferences?.[0]?.name === "same.txt");
  assert.match(await page.evaluate(() => window.fixture.copiedReferences[0].directory), /[\\/]src[\\/]Api[\\/]Models$/);
  await page.evaluate(() => { delete window.fixture.copiedReferences; });
  await controller.press("Escape");
  await review.waitFor({ state: "hidden" });
  await page.evaluate(() => { window.fixture.reviewTree = false; });
}

async function verifyGitChangeActions(page, leftFiles, mac) {
  const source = leftFiles.getByRole("option", { name: /^note ł\.txt/ });
  await source.click();
  await leftFiles.press("Control+k");
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const option = (group, name) => review.getByRole("group", { name: group, exact: true }).getByRole("treeitem", { name });
  const staged = option("Staged", /^note ł\.txt/);
  const added = option("Staged", /^added\.txt/);
  const unstaged = option("Unstaged", /^note ł\.txt/);
  const missing = option("Unstaged", /^folder\/deleted\.txt/);
  const fresh = option("Untracked", /^fresh\.txt/);
  const context = page.getByRole("menu", { name: /^Git actions for/ });
  const bar = page.getByRole("navigation", { name: "Git Changes actions", exact: true });
  const fileActions = page.getByRole("menu", { name: "File actions", exact: true });
  const action = (name, scope = context) => scope.getByRole("menuitem", { name, exact: true });
  // Chrome treats a Control-click as a secondary click on a macOS host, even with a different user agent.
  const toggle = (row) => row.click({ modifiers: [mac || process.platform === "darwin" ? "Meta" : "Control"] });
  const openFileActions = async () => {
    await action("File actions").press("ArrowRight");
    await fileActions.waitFor();
  };
  const viewed = page.locator(".text-window:not([hidden])");
  assert.equal(await staged.locator("[data-git-group]").textContent(), "SM");
  assert.equal(await unstaged.locator("[data-git-group]").textContent(), "WM");
  assert.equal(await missing.locator("[data-git-group]").textContent(), "WD");
  assert.equal(await fresh.locator("[data-git-group]").textContent(), "?");
  assert.ok((await unstaged.locator(".git-filename").boundingBox()).width > 30);
  for (const [key, editing] of [["F3", "false"], ["F4", "true"]]) {
    await unstaged.press(key);
    await viewed.waitFor();
    assert.equal(await viewed.getAttribute("data-editing"), editing);
    await page.waitForFunction(() => window.fixture.lastWorkingRead?.name === "note ł.txt");
    assert.equal(await page.evaluate(() => window.fixture.lastWorkingRead.directory), await page.evaluate(() => window.fixture.root));
    await button(viewed, "Close document").click();
    await page.waitForFunction((element) => element === document.activeElement, await unstaged.elementHandle());
  }
  await missing.click({ button: "right" });
  await action("Compare with HEAD").waitFor();
  await action("Show history").waitFor();
  assert.equal(await context.locator(".process-menu-heading").count(), 0);
  assert.equal(await action("Show diff").locator("kbd").textContent(), mac ? "⌃D" : "Ctrl+D");
  for (const label of ["Show diff", "Compare with HEAD", "Show history"]) await button(bar, label).waitFor();
  assert.equal(await action("File actions").count(), 0);
  await page.keyboard.press("Escape");
  await staged.click();
  await toggle(staged);
  await toggle(unstaged);
  await unstaged.click({ button: "right" });
  await context.getByText("2 selected items", { exact: true }).waitFor();
  assert.equal(await action("Show diff").count(), 0);
  for (const label of ["Stage selected files…", "Unstage selected files…", "Show diff"]) {
    assert.equal(await action(label).count(), 0);
    assert.equal(await button(bar, label).count(), 0);
  }
  assert.equal(await button(review, "Show diff").isDisabled(), true);
  await openFileActions();
  assert.equal(await action("View", fileActions).count(), 0);
  assert.equal(await action("Copy…", fileActions).locator("kbd").textContent(), "F5");
  for (const [menuLabel, title] of [["Move to Trash…", "Move to Trash"], ["Delete permanently…", "Delete permanently"]]) {
    await action(menuLabel, fileActions).click();
    const confirmation = page.getByRole("dialog", { name: title, exact: true });
    await confirmation.getByText(/note ł\.txt/).waitFor();
    await button(confirmation, "Cancel").click();
    await unstaged.press("Shift+F10");
    await openFileActions();
  }
  await action("Copy files to clipboard", fileActions).click();
  await page.waitForFunction(() => window.fixture.copiedReferences);
  assert.deepEqual(await page.evaluate(() => window.fixture.copiedReferences), [
    { directory: await page.evaluate(() => window.fixture.root), name: "note ł.txt" },
  ]);
  await unstaged.press("F5");
  const copy = page.getByRole("dialog", { name: "Copy", exact: true });
  await copy.getByText(/note ł\.txt/).waitFor();
  await button(copy, "Cancel").click();
  await unstaged.click();
  await toggle(unstaged);
  await toggle(fresh);
  await fresh.click({ button: "right" });
  await action("Stage selected files…").waitFor();
  await page.keyboard.press("Escape");
  await button(bar, "Stage selected files…").click();
  const stage = page.getByRole("dialog", { name: "Stage selected files", exact: true });
  await stage.getByText(/replace.*staged versions/).waitFor();
  await button(stage, "Stage selected files").click();
  await page.waitForFunction(() => window.fixture.appliedIndex?.action === "stage");
  assert.deepEqual(await page.evaluate(() => window.fixture.appliedIndex.changes.map(({ path }) => path)), ["note ł.txt", "fresh.txt"]);
  await stage.waitFor({ state: "hidden" });
  await button(review, "Refresh").click();
  await page.waitForFunction(() => document.getElementById("right-git-changes")?.getAttribute("aria-busy") === "false");
  assert.equal(await unstaged.getAttribute("aria-selected"), "true");
  assert.equal(await fresh.getAttribute("aria-selected"), "true");
  await fresh.press("Insert");
  assert.equal(await fresh.getAttribute("aria-selected"), "false");
  await fresh.press("Insert");
  assert.equal(await fresh.getAttribute("aria-selected"), "true");
  await staged.click();
  await staged.press("Shift+ArrowDown");
  assert.equal(await added.getAttribute("aria-selected"), "true");
  assert.equal(await staged.getAttribute("aria-selected"), "true");
  await added.press("Shift+F10");
  await action("Unstage selected files…").click();
  const unstage = page.getByRole("dialog", { name: "Unstage selected files", exact: true });
  await unstage.getByText("added.txt", { exact: true }).waitFor();
  await button(unstage, "Cancel").click();
  await unstaged.click();
  await button(bar, "Stage hunk…").waitFor();
  await unstaged.click({ button: "right" });
  await action("Stage hunk…").click();
  const hunk = page.getByRole("dialog", { name: "Review text hunks", exact: true });
  await hunk.getByRole("combobox", { name: "Hunk", exact: true }).waitFor();
  await button(hunk, "Cancel").click();
  await unstaged.click({ button: "right" });
  await action("Discard…").waitFor();
  await page.keyboard.press("Escape");
  await button(bar, "Discard…").click();
  const discard = page.getByRole("dialog", { name: "Discard working change", exact: true });
  await discard.getByText("Restore the working file from the index. Staged changes are preserved.", { exact: true }).waitFor();
  await button(discard, "Cancel").click();
  await fresh.dblclick();
  const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
  await diff.getByText("Empty tree", { exact: true }).waitFor();
  await button(diff, "Close").click();
  await page.evaluate(() => { window.fixture.writeBlocked = true; });
  await button(review, "Refresh").click();
  await page.waitForFunction(() => document.getElementById("right-git-changes")?.getAttribute("aria-busy") === "false");
  await unstaged.click({ button: "right" });
  await action("Show diff").waitFor();
  await page.waitForFunction(() => window.fixture.reportedWriteBlocked);
  for (const label of ["Stage", "Stage hunk…", "Discard…"]) {
    assert.equal(await action(label).count(), 0);
    assert.equal(await button(bar, label).count(), 0);
  }
  await page.keyboard.press("Escape");
  await page.evaluate(() => { window.fixture.writeBlocked = false; });
  await button(review, "Close Git Changes").click();
}

async function verifyGitColors(page, files) {
  await page.evaluate(() => {
    const key = "dirlume.preferences.v1";
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...saved, theme: "light",
      activeScheme: "git-fixture", schemes: [{ id: "git-fixture", name: "Fixture", base: "light",
        colors: {}, fonts: {}, fileTypes: [{ id: "fixture-txt", name: "Fixture files", extensions: ["txt"], color: "#123456" }] }],
      bindingDefaults: 12, activeShortcutScheme: "git-shortcuts",
      shortcutSchemes: [{ id: "git-shortcuts", name: "Git shortcuts fixture", bindings: { gitChangesDiff: ["Alt+9"], gitContextMenu: [] } }],
    }));
  });
  await page.reload();
  await page.evaluate(() => { window.fixture.colorRows = true; });
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const option = (group, name) => review.getByRole("group", { name: group, exact: true }).getByRole("treeitem", { name });
  const regular = (name) => files.getByRole("option", { name }).locator(".file-name");
  const color = (locator) => locator.evaluate((node) => getComputedStyle(node).color);
  async function openChanges() {
    await files.getByRole("option", { name: /^folder/ }).click();
    await files.press("Control+k");
    await option("Unstaged", /^folder\/deleted\.txt/).waitFor();
  }
  await openChanges();
  const modified = option("Unstaged", /^note ł\.txt/).locator(".git-filename");
  const removed = option("Unstaged", /^folder\/deleted\.txt/).locator(".git-filename");
  const fallback = option("Untracked", /^LICENSE/).locator(".git-filename");
  assert.equal(await color(modified), await color(regular(/^note ł\.txt/)));
  assert.equal(await color(removed), "rgb(18, 52, 86)");
  assert.equal(await color(fallback), await color(regular(/^LICENSE/)));
  await button(review, "Close Git Changes").click();

  const options = page.getByRole("dialog", { name: "Options", exact: true });
  async function openSettings() {
    await button(page, "Options").click();
    await options.waitFor();
  }
  await openSettings();
  const search = options.getByRole("searchbox", { name: "Search settings" });
  await search.fill("show diff in git changes");
  await search.press("Enter");
  await options.getByRole("button", { name: /^Change (Alt\+9|⌥9) for Show diff in Git Changes$/ }).waitFor();
  assert.equal(await options.getByRole("button", { name: "Add shortcut for Open Git context menu", exact: true }).count(), 0);
  await search.fill("");
  await options.getByRole("button", { name: "Add shortcut for Open Git context menu", exact: true }).waitFor();
  assert.equal(await options.getByRole("button", { name: /^Remove .* from Open Git context menu$/ }).count(), 0);
  await button(options, "Keyboard shortcuts").click();
  assert.equal(await options.getByRole("button", { name: "Add shortcut for Show diff in Git Changes", exact: true }).count(), 0);
  await button(options, "Status colors").click();
  const enable = options.getByRole("checkbox", { name: "Use status color overrides", exact: true });
  await enable.check();
  for (const [status, hex] of Object.entries({
    Added: "#665511", Modified: "#285173", Deleted: "#733128", New: "#705073",
    Renamed: "#284e4e", Copied: "#574739", "Type changed": "#513463", Conflict: "#992222",
  })) {
    await button(options, status + " color").click();
    const picker = page.getByRole("dialog", { name: status + " color", exact: true });
    await picker.getByRole("textbox", { name: "HEX", exact: true }).fill(hex);
    await button(picker, "Use color").click();
    await button(options, "Clear " + status + " color").waitFor();
  }
  const preview = options.getByRole("group", { name: "Git Changes", exact: true });
  const previewModified = preview.getByRole("button", { name: /^src\/commands\.ts/ });
  const previewFilename = previewModified.locator(".git-filename");
  assert.equal(await color(previewFilename), "rgb(40, 81, 115)");
  await previewModified.press("Enter");
  assert.equal(await previewModified.getAttribute("aria-pressed"), "true");
  assert.ok(await previewModified.evaluate((node) => node.matches(":focus-visible")));
  assert.notEqual(await color(previewFilename), "rgb(40, 81, 115)");
  await previewModified.press("Enter");
  await enable.uncheck();
  assert.notEqual(await color(previewFilename), "rgb(40, 81, 115)");
  await button(options, "Done").click();
  await options.waitFor({ state: "hidden" });
  await page.reload();
  await openSettings();
  await button(options, "Status colors").click();
  assert.equal(await enable.isChecked(), false);
  assert.equal(await button(options, "Clear Modified color").isEnabled(), true);
  await enable.check();
  assert.equal(await color(previewFilename), "rgb(40, 81, 115)");
  await button(options, "Clear Deleted color").click();
  assert.equal(await button(options, "Clear Deleted color").isDisabled(), true);
  await button(options, "Done").click();
  await options.waitFor({ state: "hidden" });
  await page.evaluate(() => { window.fixture.colorRows = true; });
  await openChanges();
  assert.equal(await color(option("Staged", /^added\.txt/).locator(".git-filename")), "rgb(102, 85, 17)");
  assert.equal(await color(option("Unstaged", /^added\.txt/).locator(".git-filename")), "rgb(40, 81, 115)");
  assert.equal(await color(removed), "rgb(18, 52, 86)");
  await button(review, "Close Git Changes").click();
  await openSettings();
  await button(options, "Reset all status colors").click();
  assert.equal(await button(options, "Clear Added color").isDisabled(), true);
  assert.equal(await button(options, "Clear Modified color").isDisabled(), true);
  await button(options, "Done").click();
  await options.waitFor({ state: "hidden" });

  const diffCommand = "Show diff in Git Changes";
  const customizedDiff = review.page().getByRole("menuitem", { name: "Show diff", exact: true });
  async function openDiffShortcutSettings() {
    await openSettings();
    await search.fill("show diff in git changes");
    await search.press("Enter");
  }
  async function checkDiffHint(expected) {
    await button(options, "Done").click();
    await options.waitFor({ state: "hidden" });
    await openChanges();
    await option("Unstaged", /^note ł\.txt/).click({ button: "right" });
    await customizedDiff.waitFor();
    assert.equal(await customizedDiff.getAttribute("aria-keyshortcuts"), expected);
    assert.equal(await customizedDiff.locator("kbd").count(), expected ? 1 : 0);
    await page.keyboard.press("Escape");
    await button(review, "Close Git Changes").click();
  }
  await openDiffShortcutSettings();
  await button(options, "Add shortcut for " + diffCommand).click();
  const capture = options.locator("[data-shortcut-capture]");
  await capture.press("Alt+8");
  await checkDiffHint("Alt+9 Alt+8");
  await openDiffShortcutSettings();
  await options.getByRole("button", { name: /^Change (Alt\+9|⌥9) for Show diff in Git Changes$/ }).click();
  await capture.press("Alt+7");
  await checkDiffHint("Alt+7 Alt+8");
  await openDiffShortcutSettings();
  for (const key of [7, 8]) {
    await options.getByRole("button", { name: new RegExp(`^Remove (Alt\\+${key}|⌥${key}) from Show diff in Git Changes$`) }).click();
  }
  await checkDiffHint(null);
}

try {
  for (const platform of ["Windows NT 10.0", "X11; Linux x86_64", "Macintosh; Intel Mac OS X 10_15_7"]) {
    const page = await browser.newPage({ viewport: { width: 1150, height: 800 }, locale: "en-US", userAgent: `Mozilla/5.0 (${platform})` });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(() => {
      const windows = navigator.userAgent.includes("Windows");
      const root = windows ? "C:\\workspace ł" : "/workspace ł";
      const nested = root + (windows ? "\\folder" : "/folder");
      const other = windows ? "C:\\other" : "/other";
      const head = "a".repeat(40);
      const snapshot = { headRef: "refs/heads/local-main", head, gitDir: root + "/.git", index: "index-fixture" };
      const entry = (name, directory = false) => ({ name, directory, link: false, hidden: false, size: 12, modified: null });
      const change = (group, status, path, previousPath = null) => ({ group, status, path, previousPath });
      const note = "note ł.txt";
      const changes = [change("staged", "M", note), change("unstaged", "M", note), change("untracked", "?", "fresh.txt"),
        change("unstaged", "D", "folder/deleted.txt"), change("staged", "A", "added.txt"),
        change("staged", "R", "renamed.txt", "old/long-previous-folder-with-a-name-wider-than-the-comparison/before.txt"),
        change("unstaged", "U", "conflict.txt")];
      const treeChanges = [change("staged", "M", "src/Api/Controllers/same.txt"), change("staged", "M", "src/Api/Models/same.txt"),
        change("staged", "R", "src/Api/renamed.txt", "old/before.txt"), change("unstaged", "M", "src/Api/Controllers/same.txt"),
        change("untracked", "?", "src/Api/log.txt")];
      const content = (text) => ({ state: "available", text });
      const entries = [entry(note), entry("folder", true), ...["ignored.txt", "fresh.txt", "added.txt", "renamed.txt", "conflict.txt", "LICENSE"].map((name) => entry(name))];
      window.fixture = { root, nested, other, lastRead: null, fail: false, delay: false };
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        postMessage(data, ...args) {
          if (window.fixture.sql === "cancel" && data?.paged) {
            window.fixture.pendingComparison = this;
            return;
          }
          super.postMessage(data, ...args);
        }
        terminate() {
          if (window.fixture.pendingComparison === this) {
            window.fixture.cancelledComparison = true;
            window.fixture.pendingComparison = null;
          }
          super.terminate();
        }
      };
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (path) => { window.fixture.copiedPath = path; },
      } });
      const initialStatus = new Promise((resolve) => { window.fixture.releaseInitial = resolve; });
      if (sessionStorage.getItem("git-pane-status-loaded")) window.fixture.releaseInitial();
      sessionStorage.setItem("git-pane-status-loaded", "yes");
      window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (command, args) => {
        switch (command) {
          case "locations":
          case "user_folders": return [{ label: "Home", userFolder: true, path: root }, { label: "Downloads", userFolder: true, path: other }];
          case "list_directory": return { path: args.path, parent: null,
            entries: window.fixture.reviewTree && /[\\/](Controllers|Models)$/.test(args.path) ? [entry("same.txt")] :
              args.path === nested ? [entry("nested.txt")] :
              args.path === other ? [...entries, entry("beta", true), entry("plain", true), entry("zeta", true)] : entries, omitted: 0 };
          case "file_icons": return args.items.map(() => null);
          case "read_text":
            window.fixture.lastWorkingRead = args;
            return { text: "Working file content", encoding: "utf8", revision: "working" };
          case "read_ssh_text": return { text: "Remote file content", encoding: "utf8" };
          case "copy_path": window.fixture.copiedPath = args.path; return null;
          case "copy_file_references": window.fixture.copiedReferences = args.items; return null;
          case "git_index_state":
            window.fixture.reportedWriteBlocked = !!window.fixture.writeBlocked;
            return { snapshot, writeBlocked: window.fixture.reportedWriteBlocked, submodules: [], changes };
          case "git_bulk_plan": return { ...args, stamps: [] };
          case "git_apply_bulk": window.fixture.appliedIndex = args.plan; return null;
          case "git_hunk_plan": return { review: args, hunks: ["@@ -1 +1 @@\n-Staged line\n+Working line"] };
          case "git_discard_plan": return { review: args, diff: { patch: "-Staged line\n+Working line" } };
          case "ssh_profiles": return [{ id: "ssh", label: "Linux fixture", host: "fixture", port: 22 }];
          case "ftp_profiles": return [];
          case "connect_ssh": return { kind: "connected", id: 37, address: "Linux fixture", origin: "sftp://fixture",
            segments: ["remote"], listing: { entries: [entry(note)], omitted: 0, elevated: false } };
          case "list_ssh": return { entries: [entry(note)], omitted: 0, elevated: false };
          case "git_child_status": {
            if (args.parent !== other || !args.names.includes("folder")) return [];
            if (window.fixture.delayChild) await new Promise(resolve => { window.fixture.releaseChild = resolve; });
            if (window.fixture.childError) throw "unreadable";
            return [["folder", !!window.fixture.childChanged], ["beta", true], ["zeta", false]];
          }
          case "git_pane_location":
            if (![root, nested].includes(args.path)) throw "notRepository";
            return [root, args.path === nested ? "folder/" : ""];
          case "git_pane_status": {
            await initialStatus;
            const ssh = args.source.kind === "ssh";
            if (window.fixture.fail) throw "unreadable";
            if (!ssh && window.fixture.reviewError) throw window.fixture.reviewError;
            if (!ssh && ![root, nested].includes(args.source.directory)) throw "notRepository";
            if (!ssh && window.fixture.delay) await new Promise((resolve) => { window.fixture.release = resolve; });
            return { tracked: ssh ? undefined : ["LICENSE", "folder/nested.txt"], root: ssh ? "/remote" : root, prefix: args.source.directory === nested ? "folder/" : "",
              headRef: window.fixture.detached ? null : ssh ? "refs/heads/remote-topic" : "refs/heads/local-main",
              head: window.fixture.unborn ? null : head, metadata: null, changes: window.fixture.clean ? [] : window.fixture.reviewTree ? [...changes, ...treeChanges] : window.fixture.reviewExtra
                ? [...changes, change("untracked", "?", "elsewhere/added-after-refresh.txt")] : window.fixture.colorRows
                  ? [...changes, change("untracked", "?", "LICENSE"), change("unstaged", "M", "added.txt")] : changes };
          }
          case "git_pane_read": {
            const { source, root: readRoot, request } = args;
            window.fixture.lastRead = args;
            if (readRoot !== (source.kind === "ssh" ? "/remote" : root)) throw "wrong root";
            if (request.kind === "diff" && window.fixture.sql) {
              const line = "SELECT 1234567;\n";
              const edit = "SELECT 7654321;\n";
              const head = content(line.repeat(65536));
              const index = content(window.fixture.sql === "sparse" ? line.repeat(32768) + edit + line.repeat(32767)
                : edit.repeat(32768) + line + edit.repeat(32767));
              return [
                { change: change("staged", "M", "report.sql"), versions: { left: head, right: index } },
                { change: change("unstaged", "M", "report.sql"), versions: { left: index, right: content("SELECT 1;\n") } },
              ];
            }
            if (request.kind === "diff") return (window.fixture.reviewTree ? [...changes, ...treeChanges] : changes)
              .filter(({ path }) => path === request.path).map((change) => ({ change,
              versions: change.group === "staged" ? { left: content("Committed line"),
                right: content(window.fixture.longDiff ? "Staged line ".repeat(80) + "End of the line" : "Staged line") } :
                { left: change.group === "untracked" ? { state: "missing" } : content("Staged line"), right: content("Working line") } }));
            if (request.kind === "compare") return { left: content("Committed line"), right: content("Working line") };
            if (request.kind === "history") return { commits: [{ hash: head, shortHash: "aaaaaaa", subject: "Initial file",
              author: "Fixture Author", date: "2026-11-28T01:00:00Z", parent: null, merge: false,
              change: { path: request.path, previousPath: null, status: "A" } }], nextOffset: null };
            if (request.kind === "revision") return content("Committed line");
            return null;
          }
          case "git_compare_text": {
            const line = (text) => text ? { number: 1, text: text.trimEnd() } : null;
            return { groups: 1, blocks: [{ group: 1, rows: [{ left: line(args.left), right: line(args.right) }],
              ranges: { left: { start: 0, length: Number(!!args.left) }, right: { start: 0, length: Number(!!args.right) } } }] };
          }
          default: return null;
        }
      } };
    });
    await page.goto("http://dirlume.test/");
    const left = page.locator("#left-pane");
    const right = page.locator("#right-pane");
    const leftFiles = page.locator("#left-files");
    const rightFiles = page.locator("#right-files");
    await leftFiles.getByRole("option", { name: /^note ł\.txt/ }).click();
    assert.equal(await button(page, "Git View").isDisabled(), true);
    const before = await leftFiles.boundingBox();
    await page.evaluate(() => window.fixture.releaseInitial());
    await left.getByText("local-main", { exact: true }).waitFor();
    assert.equal(await button(page, "Git View").isEnabled(), true);
    const after = await leftFiles.boundingBox();
    assert.deepEqual([after.y, after.height], [before.y, before.height]);
    const note = leftFiles.getByRole("option", { name: /note ł\.txt.*Staged: Modified.*Unstaged: Modified/ });
    const marker = note.getByRole("button", { name: /Staged: Modified/ });
    assert.deepEqual(await marker.locator("span").allTextContents(), ["SM", "WM"]);
    assert.equal(await marker.evaluate((button) => button.scrollWidth <= button.clientWidth), true);
    await leftFiles.getByRole("option", { name: /folder.*Changes in this folder/ }).waitFor();
    for (const [name, status] of [["fresh", "Untracked"], ["added", "Staged: Added"], ["renamed", "Staged: Renamed"], ["conflict", "Unstaged: Conflict"]]) {
      await leftFiles.getByRole("option", { name: new RegExp(`^${name}\\.txt.*${status}`) }).waitFor();
    }
    assert.equal(await leftFiles.getByRole("option", { name: /ignored.*Untracked/ }).count(), 0);
    const gitHeader = left.locator(".file-columns .col-git button");
    const fileOrder = () => leftFiles.getByRole("option").evaluateAll(rows =>
      rows.map(row => row.getAttribute("aria-label").split(" ")[0]).filter(name =>
        ["added.txt", "renamed.txt", "ignored.txt"].includes(name)));
    await gitHeader.click();
    assert.deepEqual(await fileOrder(), ["added.txt", "renamed.txt", "ignored.txt"]);
    await gitHeader.click();
    assert.deepEqual(await fileOrder(), ["renamed.txt", "added.txt", "ignored.txt"]);
    await left.locator(".file-columns .col-name button").first().click();
    for (const [file, state] of [["LICENSE", "Clean"], ["note", "Modified"], ["added", "Added"], ["renamed", "Renamed"],
      ["conflict", "Conflict"], ["fresh", "Untracked"], ["folder", "Changed"]]) {
      const row = leftFiles.getByRole("option", { name: new RegExp("^" + file) }).first();
      await row.locator('[data-path-badge="' + state + '"]').waitFor();
      assert.ok((await row.locator(".file-git-status").textContent()).includes(state));
      assert.ok((await row.getAttribute("aria-label")).includes(state));
      assert.ok((await row.locator(".file-git-icon").getAttribute("data-tooltip")).includes(state));
    }
    assert.equal(await leftFiles.getByRole("option", { name: /^ignored/ }).locator("[data-path-badge]").count(), 0);
    await verifyLargeDiff(page, leftFiles);
    await verifyRepositoryReview(page, leftFiles, rightFiles);
    await verifyDiffWrapping(page, leftFiles);
    await verifyEnvironmentSwitch(page);
    await verifyChangeTrees(page, leftFiles);
    await verifyGitChangeActions(page, leftFiles, platform.startsWith("Macintosh"));
    await button(right, "Locations for right pane").click();
    await button(right, "NetBox").click();
    await rightFiles.getByRole("option", { name: /^Linux fixture/ }).dblclick();
    await right.getByText("remote-topic", { exact: true }).waitFor();
    await left.getByText("local-main", { exact: true }).waitFor();
    const menu = page.getByRole("menu", { name: "File actions", exact: true });
    const gitTrigger = menu.getByRole("menuitem", { name: "Git", exact: true });
    const action = async (name) => {
      await gitTrigger.hover();
      await menu.getByRole("menu", { name: "Git", exact: true }).getByRole("menuitem", { name, exact: true }).click();
    };
    await marker.click();
    await action("Show diff");
    const diff = page.getByRole("dialog", { name: "Show diff", exact: true });
    const root = await page.evaluate(() => window.fixture.root);
    const separator = platform.includes("Windows") ? "\\" : "/";
    const localPath = (name) => root + separator + name;
    await diff.locator(".diff-text").filter({ hasText: "Staged line" }).waitFor();
    await diff.getByRole("combobox", { name: "Change to compare" }).selectOption("unstaged");
    await diff.locator(".diff-text").filter({ hasText: "Working line" }).waitFor();
    await button(diff, "Options").click();
    await diff.getByRole("combobox", { name: "Layout", exact: true }).selectOption("unified");
    assert.equal(await diff.getByLabel("File differences", { exact: true }).getAttribute("data-layout"), "unified");
    await verifyComparisonPaths(page, diff, [localPath("note ł.txt"), localPath("note ł.txt")]);
    await button(diff, "Close").click();
    await page.waitForFunction(() => document.activeElement?.id === "left-files");
    const remoteNote = rightFiles.getByRole("option", { name: /^note ł\.txt/ });
    const remotePath = "sftp://fixture/remote/note%20%C5%82.txt";
    await remoteNote.click();
    await rightFiles.press("Shift+F11");
    const fileComparison = page.getByRole("dialog", { name: "Compare files", exact: true });
    await verifyComparisonPaths(page, fileComparison, [localPath("note ł.txt"), remotePath]);
    await page.keyboard.press("Escape");
    await fileComparison.waitFor({ state: "hidden" });
    await leftFiles.getByRole("option", { name: /^renamed\.txt/ }).click({ button: "right" });
    await action("Show diff");
    await button(diff, "Options").click();
    await diff.getByRole("combobox", { name: "Layout", exact: true }).selectOption("side-by-side");
    await button(diff, "Options").press("Escape");
    const previousPath = localPath(["old", "long-previous-folder-with-a-name-wider-than-the-comparison", "before.txt"].join(separator));
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 550, height: 690 });
    const previousHeader = diff.locator(".comparison-head .comparison-path-label").first();
    await previousHeader.focus();
    await page.getByRole("tooltip", { name: previousPath, exact: true }).waitFor();
    assert.equal(await previousHeader.locator(".comparison-path-directory").evaluate((node) => node.scrollWidth > node.clientWidth), true);
    await verifyComparisonPaths(page, diff, [previousPath, localPath("renamed.txt")]);
    const swap = platform.startsWith("Macintosh") ? "Meta+u" : "Control+u";
    await diff.getByLabel("File differences", { exact: true }).press(swap);
    await verifyComparisonPaths(page, diff, [localPath("renamed.txt"), previousPath]);
    await button(diff, "Close").click();
    await page.setViewportSize(viewport);
    await remoteNote.click({ button: "right" });
    await action("Compare with HEAD");
    const compare = page.getByRole("dialog", { name: "Compare with HEAD" });
    await compare.getByLabel("File differences", { exact: true }).waitFor();
    await verifyComparisonPaths(page, compare, [remotePath, remotePath]);
    assert.deepEqual(await page.evaluate(() => window.fixture.lastRead.source), { kind: "ssh", id: 37, segments: ["remote"] });
    await button(compare, "Close").click();
    await remoteNote.hover();
    await page.mouse.down({ button: "right" });
    await page.getByRole("status", { name: "Release to open the context menu" }).waitFor();
    await page.mouse.up({ button: "right" });
    await action("Show history");
    const history = page.getByRole("dialog", { name: "File history" });
    await history.getByRole("option", { name: /Initial file/ }).waitFor({ state: "attached" });
    await history.getByLabel("File differences", { exact: true }).waitFor();
    await button(history, "Close").click();
    await page.waitForFunction(() => document.activeElement?.id === "right-files");
    await page.evaluate(() => { window.fixture.fail = true; });
    for (const pane of [right, left]) {
      await button(pane, "Refresh folder").click();
      const icon = pane.getByRole("img", { name: "Git status unavailable", exact: true });
      await icon.waitFor();
      assert.equal(await icon.textContent(), "");
      assert.equal(await icon.getAttribute("tabindex"), "0");
      await icon.hover();
      await page.getByRole("tooltip", { name: "Git status unavailable", exact: true }).waitFor();
      await page.mouse.move(0, 0);
      await icon.focus();
      await page.getByRole("tooltip", { name: "Git status unavailable", exact: true }).waitFor();
      const colors = await icon.evaluate((element) => {
        const theme = document.documentElement.dataset.theme;
        const values = ["light", "dark"].map((base) => {
          document.documentElement.dataset.theme = base;
          const style = getComputedStyle(element);
          return { ink: style.color, warning: style.getPropertyValue("--danger").trim(), muted: style.getPropertyValue("--panel-muted").trim() };
        });
        document.documentElement.dataset.theme = theme;
        return values;
      });
      assert.notEqual(colors[0].ink, colors[1].ink);
      assert.ok(colors.every(({ warning, muted }) => warning && warning !== muted));
    }
    await remoteNote.waitFor();
    await page.evaluate(() => { window.fixture.fail = false; window.fixture.detached = true; });
    for (const pane of [right, left]) {
      await button(pane, "Refresh folder").click();
      await pane.getByText(/^Detached HEAD [a-z0-9]+$/).waitFor();
    }
    await page.evaluate(() => { window.fixture.detached = false; window.fixture.delay = true; });
    await button(left, "Refresh folder").click();
    await page.waitForFunction(() => !!window.fixture.release);
    const openLocation = async (label, pathKey) => {
      await button(left, "Locations for left pane").click();
      await pickSource(sourcePicker(page, "left"), label);
      const expected = await page.evaluate((key) => window.fixture[key], pathKey);
      await page.waitForFunction((path) => document.querySelector("#left-path")?.dataset.path === path &&
        document.querySelector("#left-files")?.getAttribute("aria-busy") === "false", expected);
    };
    await openLocation("Downloads", "other");
    await left.getByText("local-main", { exact: true }).waitFor({ state: "hidden" });
    await page.evaluate(() => window.fixture.release());
    await leftFiles.getByRole("option", { name: /^note ł\.txt(?!.*Modified)/ }).waitFor();
    const childRow = leftFiles.getByRole("option", { name: /^folder/ });
    const childMarker = childRow.locator(".file-git-status");
    const badge = childRow.locator("svg.folder-icon[data-tooltip]");
    const verifyBadge = async (status, shape) => {
      await badge.locator(`g > ${shape}`).first().waitFor();
      assert.equal(await badge.getAttribute("data-tooltip"), status);
      assert.ok((await childRow.getAttribute("aria-label")).includes(status));
      assert.equal(await childMarker.textContent(), status);
      assert.equal(await leftFiles.getByRole("option", { name: /^plain/ }).locator(".folder-icon[data-tooltip]").count(), 0);
      const icon = await badge.boundingBox();
      const mark = await badge.locator("g").boundingBox();
      for (const [axis, size] of [["x", "width"], ["y", "height"]]) {
        const center = mark[axis] + mark[size] / 2;
        assert.ok(center > icon[axis] + icon[size] / 2 && center < icon[axis] + icon[size]);
      }
    };
    await verifyBadge("Clean", "path");
    await badge.click();
    const folderOrder = () => leftFiles.getByRole("option").evaluateAll(rows =>
      rows.map(row => row.getAttribute("aria-label").split(" ")[0]).filter(name =>
        ["beta", "folder", "plain", "zeta"].includes(name)));
    await gitHeader.click();
    const first = await folderOrder();
    const arrow = await gitHeader.locator("svg").getAttribute("class");
    const changedFirst = ["beta", "folder", "zeta", "plain"];
    const cleanFirst = ["folder", "zeta", "beta", "plain"];
    assert.deepEqual(first, first[0] === "beta" ? changedFirst : cleanFirst);
    await gitHeader.click();
    assert.notEqual(await gitHeader.locator("svg").getAttribute("class"), arrow);
    assert.deepEqual(await folderOrder(), first[0] === "beta" ? cleanFirst : changedFirst);
    if (first[0] !== "beta") await gitHeader.click();
    assert.equal(await childRow.getAttribute("data-current"), "true");
    await page.evaluate(() => { window.fixture.childChanged = true; });
    await button(left, "Refresh folder").click();
    await verifyBadge("Changed", "circle");
    assert.deepEqual(await folderOrder(), ["zeta", "beta", "folder", "plain"]);
    await page.evaluate(() => { window.fixture.childChanged = false; });
    await button(left, "Refresh folder").click();
    await verifyBadge("Clean", "path");
    assert.deepEqual(await folderOrder(), cleanFirst);
    await left.locator(".file-columns .col-name button").first().click();
    const toggleGit = async () => {
      await left.locator(".file-columns .col-name").first().click({ button: "right" });
      await page.getByRole("menuitemcheckbox", { name: "Git", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("menu", { name: "Columns" }).waitFor({ state: "hidden" });
    };
    await toggleGit();
    await childMarker.waitFor({ state: "hidden" });
    assert.ok(await badge.isVisible());
    assert.match(await childRow.getAttribute("aria-label"), /Clean/);
    await toggleGit();
    await verifyBadge("Clean", "path");
    await page.evaluate(() => { window.fixture.childError = true; });
    await button(left, "Refresh folder").click();
    await badge.waitFor({ state: "hidden" });
    await page.evaluate(() => { window.fixture.childError = false; window.fixture.delayChild = true; });
    await button(left, "Refresh folder").click();
    await page.waitForFunction(() => !!window.fixture.releaseChild);
    await page.evaluate(() => { window.fixture.delay = false; window.fixture.unborn = true; });
    await openLocation("Home", "root");
    // Returning within the TTL reuses the previous checkout until Refresh.
    await left.getByText(/^local-main( · No commits yet)?$/).waitFor();
    await button(left, "Refresh folder").click();
    await left.getByText("local-main · No commits yet", { exact: true }).waitFor();
    await page.evaluate(() => window.fixture.releaseChild());
    await childMarker.getByText("Changed", { exact: true }).waitFor();
    assert.equal(await childMarker.textContent(), "Changed");
    assert.equal(await badge.count(), 0);
    await note.waitFor();
    await note.click({ button: "right" });
    await action("Compare with HEAD");
    await compare.getByText("This repository has no commits yet.", { exact: true }).waitFor();
    await button(compare, "Close").click();
    await left.locator(".file-columns .col-git").click({ button: "right" });
    await page.getByRole("menuitemcheckbox", { name: "Git", exact: true }).click();
    await left.locator(".file-columns .col-git").waitFor({ state: "hidden" });
    await note.locator('[data-path-badge="Modified"]').waitFor();
    await page.reload();
    await left.getByText("local-main", { exact: true }).waitFor();
    assert.equal(await left.locator(".file-columns .col-git").count(), 0);
    await verifyGitColors(page, leftFiles);
    await verifyCollectionReview(page, leftFiles, rightFiles);
    await page.close();
  }
  console.log("Verified local and SSH Git pane statuses, repository-wide review from both panes, shared comparisons, focus restoration, and unavailable states.");
} finally {
  await browser.close();
}
