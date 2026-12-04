import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const paneChrome = (pane) => pane.evaluate((element) => {
  const surface = (node) => {
    if (!node) return null;
    const { backgroundColor, borderColor, boxShadow, color, outline } = getComputedStyle(node);
    return { backgroundColor, borderColor, boxShadow, color, outline };
  };
  return [surface(element), ...[".pane-heading", ".pane-title svg", ".editable-dropdown", ".address-breadcrumbs"]
    .map((selector) => surface(element.querySelector(selector)))];
});

async function verifyPaneCursor(page, pane, other, layout) {
  const original = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, look: document.documentElement.dataset.look }));
  const row = (pane) => pane.locator('.file-row[data-tooltip="Subfolder"]');
  const cursor = (target) => target.evaluate((node) => {
    const { backgroundColor, borderColor, boxShadow, outline } = getComputedStyle(node);
    return { backgroundColor, borderColor, boxShadow, outline };
  });
  const selectView = async (view) => {
    for (const target of [pane, other]) await target.getByRole("button", { name: view, exact: true }).click();
  };
  for (const [theme, look] of [["light"], ["dark"], ["classic-blue"], ["lavender", "modern"],
    ["emerald", "modern"], ["midnight", "modern"], ["sunrise", "modern"]]) {
    await page.evaluate(({ theme, look }) => {
      document.documentElement.dataset.theme = theme;
      if (look) document.documentElement.dataset.look = look;
      else delete document.documentElement.dataset.look;
    }, { theme, look });
    for (const view of ["List", "Tree"]) {
      await selectView(view);
      const left = row(pane);
      const right = row(other);
      await left.click();
      const chrome = await paneChrome(pane);
      const activeCursor = await cursor(left);
      const inactiveCursor = await cursor(right);
      assert.deepEqual(await paneChrome(other), chrome, `${layout}/${theme}/${view}: pane chrome must match.`);
      assert.notDeepEqual(activeCursor, inactiveCursor);
      await pane.locator(".file-list").press("Tab");
      await page.waitForFunction((id) => document.getElementById(id)?.classList.contains("active"), await other.getAttribute("id"));
      assert.deepEqual(await paneChrome(other), chrome);
      assert.deepEqual(await paneChrome(pane), chrome);
      assert.deepEqual(await cursor(right), activeCursor);
      assert.deepEqual(await cursor(left), inactiveCursor);
      await other.locator(".file-list").press("Insert");
      assert.match(await right.getAttribute("class"), /\bmarked\b/);
      const markedCursor = await cursor(right);
      await left.click();
      assert.notDeepEqual(await cursor(right), markedCursor, `${layout}/${theme}/${view}: the cursor stays distinguishable on a marked row.`);
      assert.deepEqual(await paneChrome(pane), chrome);
      await right.click();
      await other.locator(".file-list").press("Space");
    }
  }
  await page.evaluate(({ theme, look }) => {
    document.documentElement.dataset.theme = theme;
    if (look) document.documentElement.dataset.look = look;
    else delete document.documentElement.dataset.look;
  }, original);
  await selectView("List");
  await row(pane).click();
}

export async function testFolderNavigationHeader() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const layout of ["standard", "twin", "classic"]) {
      for (const side of ["left", "right"]) {
        const page = await browser.newPage({ viewport: { width: 1540, height: 620 }, colorScheme: side === "left" ? "light" : "dark" });
        page.setDefaultTimeout(8000);
        await page.route("http://dirlume.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
        });
        await page.addInitScript((layout) => {
          localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ layout }));
          const windows = /Windows/i.test(navigator.userAgent);
          const home = windows ? "C:\\fixture" : "/fixture";
          const folder = home + (windows ? "\\" : "/") + "Subfolder";
          const withoutCapacity = home + (windows ? "\\" : "/") + "Other";
          const homeEntries = [{ name: "Subfolder", directory: true, hidden: false, link: false, size: null, modified: null }];
          const folderEntries = Array.from({ length: 120 }, (_, index) =>
            ({ name: `file-${index}.txt`, directory: false, hidden: false, link: false, size: index, modified: null }));
          const pendingListing = new Promise((complete) => { window.showFolderContents = complete; });
          const pendingSpace = new Promise((complete) => { window.showFolderSpace = complete; });
          window.__TAURI_INTERNALS__ = {
            transformCallback: () => 1,
            invoke: async (command, args) => {
              if (command === "locations") return [{ label: "Home", path: home }, { label: "Other volume", path: withoutCapacity }];
              if (command === "list_directory") {
                if (args.path === folder) {
                  await pendingListing;
                  return { path: folder, parent: home, entries: folderEntries, omitted: 0 };
                }
                return { path: args.path, parent: null, entries: homeEntries, omitted: 0 };
              }
              if (command === "disk_space") {
                if (args.path === withoutCapacity) return null;
                if (args.path === folder) await pendingSpace;
                return { available: args.path === folder ? 1024 : 2048, total: 4096 };
              }
              if (command === "file_icons") return args.items.map(() => null);
              return null;
            },
          };
        }, layout);
        await page.goto("http://dirlume.test/");
        const pane = page.locator(`#${side}-pane`);
        const other = page.locator(`#${side === "left" ? "right" : "left"}-pane`);
        const columns = pane.locator(".file-columns");
        const list = pane.locator(".file-list");
        const footer = pane.locator(".pane-footer");
        const capacity = (label) => footer.getByRole("button", { name: "Analyze space", exact: true })
          .filter({ has: page.getByText(label, { exact: true }) });
        const bounds = () => columns.evaluate((header) => {
          const { x, y, width, height } = header.getBoundingClientRect();
          return { x, y, width, height, nameEdge: header.querySelector(".col-name").getBoundingClientRect().right };
        });
        await list.locator('[data-tooltip="Subfolder"]').click();
        const control = capacity("2 KiB free of 4 KiB");
        await control.waitFor();
        assert.equal(await control.getAttribute("data-tooltip"), "2 KiB free of 4 KiB, 2 KiB used");
        assert.ok(await pane.evaluate((element) => {
          const heading = element.querySelector(".pane-heading").getBoundingClientRect();
          const places = element.querySelector(".drive-bar").getBoundingClientRect();
          const views = element.querySelector(".pane-view-toolbar").getBoundingClientRect();
          const navigation = element.querySelector(".navigation").getBoundingClientRect();
          return places.top < heading.bottom && views.top < heading.bottom &&
            Math.abs(places.top + places.height / 2 - views.top - views.height / 2) <= 2 &&
            Math.abs(heading.bottom - navigation.top) <= 1;
        }), `Shortcuts and view controls should fit above navigation in ${layout}.`);
        assert.deepEqual(await paneChrome(pane), await paneChrome(other));
        if (side === "left") await verifyPaneCursor(page, pane, other, layout);
        await list.press("Tab");
        await page.waitForFunction((id) => document.getElementById(id)?.classList.contains("active"), await other.getAttribute("id"));
        await list.locator('[data-tooltip="Subfolder"]').click();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const before = await bounds();
        await list.press("Enter");
        await pane.getByRole("button", { name: "Cancel folder navigation", exact: true }).waitFor();
        assert.deepEqual(await bounds(), before, `The ${layout} ${side} column header moved during navigation.`);

        await page.evaluate(() => window.showFolderContents());
        await list.locator('[data-tooltip="file-0.txt"]').waitFor();
        assert.deepEqual(await bounds(), before, `The ${layout} ${side} column header moved when the list changed.`);
        assert.equal(await footer.locator(".pane-free-full").count(), 0, "The previous capacity is cleared while the new value loads.");
        await page.evaluate(() => window.showFolderSpace());
        await capacity("1 KiB free of 4 KiB").waitFor();
        assert.deepEqual(await bounds(), before, `The ${layout} ${side} column header moved when free space arrived.`);
        await list.locator('[data-tooltip="file-0.txt"]').click();
        assert.notEqual(await list.locator("[data-current='true']").evaluate((node) => getComputedStyle(node).boxShadow), "none");
        await page.setViewportSize({ width: 780, height: 600 });
        for (const name of ["List", "Tree", "Folder sizes", "Filter folder", "Refresh folder", "Back", "Forward", "Parent folder"]) {
          await pane.getByRole("button", { name, exact: true }).waitFor();
        }
        await pane.getByRole("button", { name: "Other volume", exact: true }).click();
        await list.locator('[data-tooltip="Subfolder"]').waitFor();
        assert.equal(await footer.locator(".pane-free-full").count(), 0);
        await page.close();
      }
    }
    console.log("Verified matching pane chrome, List and Tree cursors across layouts and themes, compact headers, and current capacity.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testFolderNavigationHeader();
