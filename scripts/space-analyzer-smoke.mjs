import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { openSourceSubmenu, pickSource, selectSourceRow, sourcePicker } from "./pane-source-smoke-helpers.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const row = (scope, name) => scope.locator(".space-tree-row").filter({ has: scope.page().getByText(name, { exact: true }) });
const pane = (page, side) => page.getByRole("region", { name: side + " pane", exact: true });

async function finished(analyzer) {
  await button(analyzer, "Rescan").waitFor();
  await button(analyzer, "Stop").waitFor({ state: "hidden" });
}

async function assertBreadcrumbs(analyzer, names) {
  const bar = analyzer.locator(".space-target .address-breadcrumbs");
  await button(bar, "Show parent folders").waitFor({ state: "hidden" });
  assert.deepEqual(await bar.locator(".address-ancestor:not([hidden]) > button, .address-source > span, .address-current").allTextContents(), names);
  const glyphs = await bar.locator(".address-separator:visible").allTextContents();
  const source = await bar.locator(".address-source > svg").count();
  assert.equal(glyphs.length + source, names.length - (names[0] === "/" ? 2 : 1));
  assert.ok(glyphs.every((glyph) => glyph === (names[0].endsWith(":") ? "\\" : "/")));
}

async function fixture(browser, layout, source = "local", diskBinding) {
  const windows = ["local", "long", "unc"].includes(source);
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 },
    userAgent: windows ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" : source === "mac" ?
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" : "Mozilla/5.0 (X11; Linux x86_64)" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(({ windows, layout, source, diskBinding }) => {
    const joiner = windows ? "\\" : "/";
    const base = source === "unc" ? "\\\\fixture\\storage" : source === "long" ?
      "C:\\A long directory with many characters\\Demo\\Reports\\Archive" :
      windows ? "C:\\fixture\\mount" : source === "mac" ? "/Users/fixture" : source === "deep-mounted" ? "/mnt/samba/demo/reports/archive" : "/mnt/samba";
    const folder = base + joiner + "open";
    const other = windows ? "D:\\other" : "/other";
    const gib = 1024 ** 3;
    const file = (name, size, allocated, allocationId) => ({
      name, directory: false, link: false, hidden: name.startsWith("."), size, allocated, allocationId, modified: null,
    });
    const dir = (name, link = false) => ({ ...file(name, null), directory: true, link });
    const listing = (entries) => ({ entries, omitted: 0 });
    const fileA = file("payload.dat", Math.round(7.2 * gib), Math.round(7.2 * gib));
    const branchExtra = Math.round(9.6 * gib) - fileA.allocated;
    const large = 20 * gib - fileA.allocated - branchExtra - 4096;
    const top = [dir("branch"), file("largest.dat", 1, large), dir("empty"), dir("locked"),
      file("shared-a", 4096, 4096, "unique"), file("shared-b", 4096, 4096, "unique"),
      file(".hidden", 0, 0), file("unknown", null), dir("outside-link", true)];
    const logical = (segments, withAllocations = false) => {
      if (!segments.length) return listing([dir("open"), dir("outside-root")]);
      if (segments.join("/") === "open") return listing([dir("nested"), dir("broken"), dir("link", true)]);
      if (segments.at(-1) === "broken") throw new Error(window.spaceFailure || "Permission denied");
      if (segments.at(-1) === "outside-root") return listing([]);
      return listing([file("remote.dat", 1234, withAllocations ? 4096 : undefined)]);
    };
    if (!localStorage.getItem("dirlume.preferences.v1")) {
      const preferences = { layout };
      if (diskBinding !== undefined) Object.assign(preferences, { bindingDefaults: 9,
        activeShortcutScheme: "fixture", shortcutSchemes: [{ id: "fixture", name: "Fixture keys",
          bindings: diskBinding === "previous-defaults" ? { address: ["Ctrl+L"], diskInformation: ["Ctrl+Shift+L"] } :
            { diskInformation: diskBinding ? [diskBinding] : [] } }] });
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify(preferences));
    }
    localStorage.setItem("dirlume.remote-connections", JSON.stringify([
      { kind: "server", id: "server", label: "Server fixture", credential: "fixture-invitation" },
    ]));
    window.spaceCalls = [];
    window.spaceWatches = new Map();
    window.notifySpaceFolder = (path) => {
      for (const watch of window.spaceWatches.values()) {
        if (watch.path === path) watch.changes.onmessage(null);
      }
    };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args = {}) => {
        switch (command) {
          case "locations":
          case "user_folders": return [{ label: "Home", userFolder: true, path: folder }, { label: "Downloads", userFolder: true, path: other }];
          case "disk_space": return source === "local" ? { available: 1_000_000, total: 2_000_000 } : null;
          case "ssh_volume_space":
            window.spaceCalls.push({ command, ...args });
            if (window.diskSpaceFailure) throw new Error("Storage request failed.");
            if (window.waitDiskSpace) await new Promise((resolve) => { window.finishDiskSpace = resolve; });
            return args.segments.at(-1) === "nested" ? null : { total: 32 * gib, available: 8 * gib, used: 20 * gib };
          case "server_volume_space":
            window.spaceCalls.push({ command, ...args });
            return { total: 64 * gib, available: 16 * gib, used: 48 * gib };
          case "volume_information":
            window.spaceCalls.push({ command, path: args.path, smbUri: args.smbUri });
            if (args.smbUri) return { path: args.smbUri, share: true, filesystem: "SMB",
              capacity: { total: 128 * gib, available: 32 * gib, used: 96 * gib }, driveType: "network" };
            if (args.path === other) return { path: other, share: false, label: "Other fixture disk", filesystem: windows ? "NTFS" : "ext4",
              capacity: { total: 8192, available: 4096 } };
            return { path: base, share: source === "unc" || source === "mounted", label: "Fixture disk",
              filesystem: windows ? "NTFS" : "smbfs", capacity: source === "unc" ? null : { total: 4096, available: 1024, used: 2048 },
              driveType: source === "local" ? "fixed" : "network", identifier: source === "local" ? "ABCD-1234" : null };
          case "disk_system_information":
            return { computer: "FIXTURE-PC", user: "fixture-user", elevated: false, memoryTotal: 16 * gib, memoryAvailable: 8 * gib,
              memoryInstalled: 18 * gib, commitUsed: 5 * gib, commitLimit: 25 * gib };
          case "locking_processes": {
            window.spaceCalls.push({ command, paths: args.paths });
            if (window.folderLockFixture === "failure") throw new Error("Fixture denied the scan.");
            if (window.folderLockFixture === "wait") await new Promise((resolve) => { window.finishFolderLock = resolve; });
            const held = window.folderLockFixture === "held" || window.folderLockFixture === "wait";
            return { incomplete: window.folderLockFixture === "incomplete", processes: held ? [
              { name: "Fixture editor", pid: 713, started: 123, executable: "C:\\Very long folder name\\App\\editor.exe", canTerminate: false },
            ] : [] };
          }
          case "disk_folder_readme": {
            if (!window.diskReadmeFixture) return { kind: "missing" };
            if (window.diskReadmeFixture === "markdown") return {
              kind: "preview", name: "README.md", truncated: true,
              text: "# Folder guide\n\n**Important**\n\n- First step\n\n| Name | Value |\n| --- | --- |\n| One | Two |\n\n```text\nexample\n```\n\n" +
                "More details.\n\n".repeat(50),
            };
            if (args.path === folder) {
              await new Promise((resolve) => { window.finishOldReadme = resolve; });
              return { kind: "preview", name: "README.md", text: "Stale README", truncated: false };
            }
            return args.path.endsWith(joiner + "branch")
              ? { kind: "preview", name: "README.txt", text: "# Nested README preview", truncated: true }
              : { kind: "missing" };
          }
          case "read_text":
            window.spaceCalls.push({ command, ...args });
            return { text: "Full nested README text", encoding: "utf8" };
          case "space_mount": return { path: base, share: source === "unc" || source === "mounted" };
          case "watch_directory": window.spaceWatches.set(args.id, args); return;
          case "unwatch_directory": window.spaceWatches.delete(args.id); return;
          case "create_folders":
            window.spaceCalls.push({ command, directory: args.directory });
            window.createdSpaceFolder = args.request.name;
            return { last: args.request.name, failure: null };
          case "list_directory":
            if (window.spaceOperationFixture && (args.path.endsWith(joiner + "alpha") || args.path.endsWith(joiner + "beta"))) {
              return { path: args.path, parent: null, ...listing([file("same.txt", 13, 4096)]) };
            }
            return { path: args.path, parent: null, ...listing(args.path === folder
              ? [dir("branch"), ...Array.from({ length: 135 }, (_, i) => file("row-" + i, i))]
              : [fileA, ...(args.path === other && window.createdSpaceFolder ? [dir(window.createdSpaceFolder)] : [])]) };
          case "connect_smb":
            if (window.diskSmbFixture) return { kind: "opened", warning: null,
              listing: { path: folder, parent: base, ...listing([dir("nested")]) },
              mount: { server: "smb://fixture/", root: base, share: "smb://fixture/storage" } };
            return { kind: "opened", warning: null, listing: { path: args.path, parent: null, ...listing([dir("open")]) } };
          case "scan_local_space": {
            window.spaceCalls.push({ command, root: args.root });
            const send = (event) => args.output.onmessage(event);
            const batch = (...changes) => send({ kind: "batch", changes });
            const child = (parent, entry) => ({ parent, name: entry.name, directory: entry.directory,
              size: entry.size, allocated: entry.allocated ?? null, shared: false });
            const closed = (id, error = null) => ({ closed: id, error, partial: !!error });
            if (window.holdVolumeScan && args.root === base) {
              send({ kind: "start", strategy: "walk" });
              batch(child(0, dir("Temp")), child(0, file("already-scanned.dat", 4096, 4096)), closed(0));
              await new Promise((resolve) => { window.finishVolumeScan = resolve; });
              batch(child(1, file("last-file.dat", 8192, 8192)), closed(1));
              send({ kind: "finished" });
              return;
            }
            if (window.spaceSizingFixture) {
              send({ kind: "start", strategy: "walk" });
              const entries = Array.from({ length: 180 }, (_, i) => file(`sample-${i}.dat`, 1024 + i, 4096 + i));
              batch(child(0, dir("More files")), ...entries.map((entry) => child(0, entry)), closed(0),
                child(1, file("Nested files.dat", 20_000, 24_576)), closed(1));
              send({ kind: "finished" });
              return;
            }
            if (window.denseTreemap) {
              send({ kind: "start", strategy: "walk" });
              const media = Array.from({ length: 16 }, (_, i) => file(`media-${i}.dat`, Math.round(1.4 * gib), 2 * gib));
              const small = Array.from({ length: 54 }, (_, i) => file(`small-${i}.dat`, 8 * 1024 ** 2, 16 * 1024 ** 2));
              batch(child(0, dir("Recordings")), child(0, file("Archive.dat", 6 * gib, 9 * gib)),
                ...[...media, ...small].map((entry) => child(0, entry)), closed(0),
                child(1, file("Video.dat", 10 * gib, 12 * gib)), closed(1));
              send({ kind: "finished" });
              return;
            }
            if (window.spaceOperationFixture) {
              send({ kind: "start", strategy: "walk" });
              batch(child(0, dir("alpha")), child(0, dir("beta")), closed(0),
                child(1, file("same.txt", 7, 4096)), closed(1));
              const name = window.spaceOperationFixture.beta;
              if (name) batch(child(2, file(name, 13, 4096)));
              batch(closed(2));
              send({ kind: "finished" });
              return;
            }
            send({ kind: "start", strategy: "mft" });
            batch(child(0, file("discarded-before-fallback", 123, 4096)));
            send({ kind: "start", strategy: "walk" });
            if (window.failSpaceRoot) throw new Error("Permission denied");
            if (args.root === base) {
              batch(child(0, file("root-only", 1, 4096)), closed(0));
            } else {
              const children = top.filter((entry) => !entry.link).map((entry) => child(0, entry));
              Object.assign(children.find((entry) => entry.name === "shared-b"), { shared: true, allocated: 0 });
              batch(...children, closed(0));
              if (window.holdSpace) {
                await new Promise((resolve) => { window.finishOldSpace = resolve; });
                batch(child(1, file("stale.dat", large, large)));
              } else {
                const sub = children.length + 1;
                batch(child(1, dir("sub")), child(1, file("extra.dat", 2, branchExtra)), closed(1),
                  child(sub, fileA), closed(sub), closed(3), closed(4, "Permission denied"));
              }
            }
            send({ kind: "finished" });
            return;
          }
          case "cancel_space_scan": window.spaceCalls.push({ command, id: args.id }); return;
          case "transfer_item":
            window.spaceCalls.push({ command, request: args.request });
            if (args.request.moving && args.request.source.directory === folder + joiner + "beta") {
              window.spaceOperationFixture.beta = args.request.destination.split(joiner).at(-1);
            }
            return { kind: "completed" };

          case "ftp_profiles": return [{ id: "ftp", label: "FTP fixture", host: "fixture", port: 21 }];
          case "ssh_profiles": return [{ id: "sftp", label: "SFTP fixture", host: "fixture", port: 22 },
            ...(window.sudoScanFixture ? [{ id: "sftp-other", label: "Other SFTP fixture", host: "other", port: 22 }] : [])];
          case "connect_ftp": return { id: 1, address: "fixture", origin: "ftp://fixture", segments: ["open"], listing: logical(["open"]) };
          case "connect_ssh": {
            const other = args.id === "sftp-other";
            const address = other ? "other" : "fixture";
            return { kind: "connected", id: other ? 5 : 2, address, origin: "sftp://" + address, segments: ["open"],
              listing: window.sudoScanFixture ? listing([dir("restricted-a"), dir("restricted-b"), dir("visible")]) : logical(["open"]) };
          }
          case "connect_saved_server": return { id: 3, origin: "https://fixture", address: "fixture", share: "fixture-share", listing: logical([]) };
          case "list_ssh": {
            const sudo = window.sudoScanFixture;
            if (!sudo) {
              window.spaceCalls.push({ command, ...args });
              return { ...logical(args.segments), elevated: false };
            }
            if (args.segments.at(-1) === "open") return { ...listing([dir("restricted-a"), dir("restricted-b"), dir("visible")]), elevated: false };
            if (!args.segments.at(-1)?.startsWith("restricted")) return { ...listing([file("public.txt", 2048)]), elevated: false };
            sudo.reads.push({ id: args.id, reuse: args.reuseSudo });
            if (args.sudoPassword !== undefined) {
              sudo.attempts.push({ id: args.id, password: args.sudoPassword });
              if (args.sudoPassword !== (args.id === 5 ? "" : "fixture-password")) throw new Error("Incorrect sudo password.");
              sudo.authorized.add(args.id);
            } else if (!(args.reuseSudo && sudo.authorized.has(args.id))) {
              if (sudo.hold) await new Promise((resolve) => { sudo.blocked.push(resolve); });
              throw new Error("SSH permission denied.");
            }
            return { ...listing([file("protected.txt", 4096)]), elevated: true };
          }
          case "list_ftp":
          case "list_server":
            window.spaceCalls.push({ command, ...args });
            return { ...logical(args.segments, command === "list_server"), elevated: false };
          case "file_icons": return args.items.map(() => null);
          default: return null;
        }
      },
    };
  }, { windows, layout, source, diskBinding });
  await page.goto("http://dirlume.test/", { waitUntil: "domcontentloaded", timeout: 20_000 });
  await button(pane(page, "left"), "Analyze space").waitFor();
  return page;
}

async function openSource(page, menu, profile, side = "left") {
  const target = pane(page, side);
  await button(target, "Locations for " + side + " pane").click();
  if (menu === "Remote computers") await selectSourceRow(await openSourceSubmenu(sourcePicker(page, side), menu), profile);
  else {
    await button(target, menu).click();
    await target.getByRole("option", { name: new RegExp("^" + profile) }).dblclick();
  }
}

async function checkTreemapLabels(page, analyzer) {
  const tile = (name) => analyzer.getByRole("button", { name });
  const hasLabel = (button, fit) => button.locator(`.space-tile-label[data-fit=${fit}]`);
  const metric = analyzer.getByRole("combobox", { name: "Size metric" });
  const tooltip = page.locator(".app-tooltip");
  await button(analyzer, "Treemap").click();
  await hasLabel(tile(/^Recordings, 12 GiB$/), "both").waitFor();
  const more = tile(/^More items, 128 MiB$/);
  await more.hover();
  await tooltip.getByText("More items, 128 MiB", { exact: true }).waitFor();

  await page.setViewportSize({ width: 800, height: 500 });
  const sizeOnly = analyzer.locator('.space-tile-label[data-fit="size"]').first();
  await sizeOnly.locator(":scope > span").waitFor();
  assert.equal(await sizeOnly.locator("strong").isVisible(), false);
  assert.match(await sizeOnly.locator(":scope > span").textContent(), /^\d+(?:[.,]\d+)? [GM]iB$/);
  const hidden = analyzer.locator('.space-tile:has(.space-tile-label[data-fit="none"])').first();
  await hidden.hover();
  const hiddenLabel = await hidden.getAttribute("aria-label");
  await tooltip.getByText(hiddenLabel, { exact: true }).waitFor();
  assert.equal(await hidden.locator(".space-tile-label > span").isVisible(), false);

  await page.setViewportSize({ width: 1120, height: 760 });
  await metric.selectOption("logical");
  const recordings = tile(/^Recordings, 10 GiB$/);
  const label = hasLabel(recordings, "both");
  await label.getByText("10 GiB", { exact: true }).waitFor();
  await button(analyzer, "Treemap").hover();
  await recordings.hover();
  await tooltip.getByText("Recordings, 10 GiB", { exact: true }).waitFor();
  assert.equal(await tile(/^More items, 64 MiB$/).count(), 1);
}

async function testSharedScanAuthorization(browser) {
  const page = await fixture(browser, "standard", "sftp");
  await page.evaluate(() => {
    window.sudoScanFixture = { hold: true, blocked: [], attempts: [], reads: [], authorized: new Set() };
  });
  const left = pane(page, "left");
  const right = pane(page, "right");
  const files = left.getByRole("listbox");
  const permission = page.getByRole("dialog", { name: "SSH permissions", exact: true });
  const confirm = button(permission, "Continue with sudo");
  const password = permission.getByLabel("Sudo password", { exact: true });
  const progress = left.locator(".pane-measurement");
  async function measure() {
    await files.getByRole("option", { name: /^\.\./ }).click();
    await files.press("F3");
    await progress.waitFor();
  }
  await openSource(page, "NetBox", "SFTP fixture");
  await openSource(page, "NetBox", "SFTP fixture", "right");
  await measure();
  await page.waitForFunction(() => window.sudoScanFixture.blocked.length === 1);
  await button(right, "Analyze space").click();
  const analyzer = page.locator(".space-analyzer-right");
  await page.waitForFunction(() => window.sudoScanFixture.blocked.length === 2);
  await page.evaluate(() => {
    window.sudoScanFixture.hold = false;
    window.sudoScanFixture.blocked.splice(0).forEach((resolve) => resolve());
  });
  await permission.waitFor();
  await password.fill("wrong-password");
  await confirm.click();
  await permission.getByRole("alert").filter({ hasText: "Incorrect sudo password." }).waitFor();
  await password.fill("fixture-password");
  await confirm.click();
  await progress.waitFor({ state: "hidden" });
  await finished(analyzer);
  assert.equal(await permission.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.sudoScanFixture.attempts), [
    { id: 2, password: "wrong-password" }, { id: 2, password: "fixture-password" },
  ]);
  await row(analyzer, "restricted-a").getByText("4 KiB", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => window.sudoScanFixture.reads.filter(({ reuse }) => reuse).length >= 4));
  await button(analyzer, "Close").click();

  await openSource(page, "NetBox", "Other SFTP fixture", "right");
  await button(right, "Analyze space").click();
  await permission.getByText("other", { exact: true }).waitFor();
  assert.equal(await password.inputValue(), "");
  await confirm.click();
  await finished(analyzer);
  assert.deepEqual(await page.evaluate(() => window.sudoScanFixture.attempts.at(-1)), { id: 5, password: "" });
  await button(analyzer, "Close").click();

  await page.evaluate(() => { window.sudoScanFixture.authorized.delete(2); });
  await measure();
  await permission.waitFor();
  await button(permission, "Cancel").click();
  await progress.waitFor({ state: "hidden" });
  await files.getByRole("option", { name: /^visible/ }).getByText("2 KiB", { exact: true }).waitFor();
  await files.getByRole("option", { name: /^restricted-b/ }).getByText("Unavailable", { exact: true }).waitFor();
  assert.equal(await permission.count(), 0);
  assert.equal(await page.evaluate(() => window.sudoScanFixture.attempts.length), 3);

  await measure();
  await permission.waitFor();
  await password.fill("fixture-password");
  await confirm.click();
  await progress.waitFor({ state: "hidden" });
  assert.equal(await permission.count(), 0);
  assert.equal(await page.evaluate(() => window.sudoScanFixture.attempts.length), 4);
  await page.close();
  console.log("Verified shared sudo during concurrent measurements, independent connections, and skipping denied folders after canceling.");
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  await testSharedScanAuthorization(browser);
  for (const [layout, source] of [["standard", "local"], ["twin", "mounted"], ["classic", "local"]]) {
    const page = await fixture(browser, layout, source);
    await page.evaluate(() => { window.spaceSizingFixture = true; });
    const left = pane(page, "left");
    const right = pane(page, "right");
    const listRow = (panel) => panel.locator(".file-row").first();
    const metrics = (item) => item.evaluate((node) => ({
      font: getComputedStyle(node).fontFamily, size: parseFloat(getComputedStyle(node).fontSize), height: node.getBoundingClientRect().height,
    }));
    await listRow(left).waitFor();
    await listRow(right).waitFor();
    const before = await metrics(listRow(left));
    const rightBefore = await metrics(listRow(right));
    await button(left, "Analyze space").click();
    const analyzer = page.locator(".space-analyzer-left");
    const grid = analyzer.getByRole("treegrid");
    await row(grid, "More files").waitFor();
    const gridRow = grid.locator(".space-tree-row").first();
    assert.deepEqual(await metrics(gridRow), before);
    await row(grid, "More files").click();
    await grid.press("ArrowRight");
    await row(grid, "Nested files.dat").waitFor();
    await grid.press("End");
    await page.waitForFunction(() => {
      const tree = document.querySelector(".space-analyzer-left .space-tree");
      const selected = document.getElementById(tree.getAttribute("aria-activedescendant"));
      return selected?.getAttribute("aria-rowindex") === tree.getAttribute("aria-rowcount");
    });
    const target = await grid.getAttribute("aria-activedescendant");
    assert.ok(target);
    await grid.getByRole("columnheader", { name: "Name", exact: true }).hover();
    await page.keyboard.down("Control");
    for (let size = before.size + 1; size <= 20; size++) {
      await page.mouse.wheel(0, -100);
      await page.waitForFunction((size) => getComputedStyle(document.querySelector(".space-analyzer-left")).fontSize === `${size}px`, size);
    }
    await page.keyboard.up("Control");
    const measured = await page.waitForFunction((id) => {
      const tree = document.querySelector(".space-analyzer-left .space-tree");
      const selected = document.getElementById(id);
      if (!selected || tree.getAttribute("aria-activedescendant") !== id) return false;
      const probe = tree.querySelector(".file-row-probe").getBoundingClientRect();
      const scroll = tree.querySelector(".space-tree-scroll").getBoundingClientRect();
      const { top, bottom, height } = selected.getBoundingClientRect();
      const style = getComputedStyle(selected);
      if (style.fontSize !== "20px" || Math.abs(height - probe.height) > .04 || top < scroll.top - 1 || bottom > scroll.bottom + 1) return false;
      return { font: style.fontFamily, size: parseFloat(style.fontSize), height };
    }, target);
    const enlarged = await measured.jsonValue();
    await measured.dispose();
    assert.equal(enlarged.size, 20);
    assert.ok(enlarged.height > before.height);
    assert.equal(await grid.getAttribute("aria-activedescendant"), target);
    assert.deepEqual(await metrics(listRow(right)), rightBefore);
    assert.equal(await grid.evaluate((node) => {
      const scroll = node.querySelector(".space-tree-scroll").getBoundingClientRect();
      const selected = document.getElementById(node.getAttribute("aria-activedescendant")).getBoundingClientRect();
      const rows = [...node.querySelectorAll(".space-tree-row")];
      return selected.top >= scroll.top - 1 && selected.bottom <= scroll.bottom + 1 && rows.every((row, index) => {
        const bounds = row.getBoundingClientRect();
        const size = row.querySelector(".space-size").getBoundingClientRect();
        return size.top >= bounds.top && size.bottom <= bounds.bottom &&
          (index === 0 || Math.abs(bounds.top - rows[index - 1].getBoundingClientRect().bottom) < .04);
      });
    }), true);
    await grid.press("ArrowUp");
    assert.notEqual(await grid.getAttribute("aria-activedescendant"), target);
    await grid.press("Home");
    await row(grid, "More files").click();
    await grid.press("ArrowLeft");
    await row(grid, "Nested files.dat").waitFor({ state: "hidden" });
    await button(analyzer, "Close").click();
    assert.deepEqual(await metrics(listRow(left)), enlarged);
    await page.close();
  }
  console.log("Verified measured Space Analyzer rows, independent pane font sizes, virtual scrolling, and visible keyboard selection.");

  const local = await fixture(browser, "standard");
  const left = pane(local, "left");
  const files = left.getByRole("listbox", { name: "left files" });
  await files.getByRole("option", { name: /^branch/ }).click();
  await files.evaluate((node) => { node.scrollTop = 740; });
  const scroll = await files.evaluate((node) => node.scrollTop);
  assert.ok(scroll > 0);
  const chosen = await files.getAttribute("aria-activedescendant");
  await button(left, "Analyze space").click();
  const analyzer = local.getByRole("region", { name: "Space Analyzer", exact: true });
  await finished(analyzer);
  await assertBreadcrumbs(analyzer, ["C:", "fixture", "mount", "open"]);
  assert.ok((await local.evaluate(() => window.spaceCalls[0].root)).endsWith("\\mount\\open"));
  const grid = analyzer.getByRole("treegrid");
  const roots = await grid.locator(".space-entry-label").allTextContents();
  assert.deepEqual(roots.slice(0, 3), ["open", "largest.dat", "branch"]);
  assert.ok(!roots.includes("outside-link"));
  assert.ok(!roots.includes("discarded-before-fallback"));
  assert.match(await row(grid, "branch").locator(".space-size").innerText(), /48%/);
  await row(grid, "branch").click();
  await grid.press("ArrowRight");
  await row(grid, "sub").waitFor();
  assert.match(await row(grid, "sub").locator(".space-size").innerText(), /75%/);
  assert.match(await row(grid, "empty").locator(".space-size").innerText(), /0 B\s*0%/);
  await row(grid, "shared-b").getByText("Shared allocation").waitFor();
  await row(grid, "locked").getByText("Unavailable").waitFor();
  await analyzer.getByRole("combobox", { name: "Size metric" }).selectOption("logical");
  assert.equal(await grid.locator(".space-entry-label").nth(1).textContent(), "branch");
  await button(analyzer, "Treemap").click();
  assert.equal(await analyzer.locator(".space-map-heading > span").textContent(), "branch");
  await analyzer.getByRole("button", { name: /^sub,/ }).click();
  await analyzer.getByRole("button", { name: /^payload.dat,/ }).click();
  await assertBreadcrumbs(analyzer, ["C:", "fixture", "mount", "open", "branch", "sub"]);
  await button(analyzer, "Show in other pane").click();
  await pane(local, "right").getByRole("option", { name: /^payload.dat/, selected: true }).waitFor();
  await button(analyzer, "Close").click();
  await files.waitFor();
  await local.waitForFunction(() => document.activeElement?.id === "left-files");
  assert.equal(await files.evaluate((node) => node.scrollTop), scroll);
  assert.equal(await files.getAttribute("aria-activedescendant"), chosen);

  await local.evaluate(() => { window.holdSpace = true; });
  await files.focus();
  await local.keyboard.down("ControlLeft");
  await local.keyboard.press("Digit5");
  await local.keyboard.up("ControlLeft");
  await local.waitForFunction(() => window.finishOldSpace);
  await button(analyzer, "Tree").click();
  await row(analyzer, "branch").waitFor();
  const rootsBeforeSwap = await local.evaluate(() => window.spaceCalls.filter(({ command }) => command === "scan_local_space").length);
  await button(analyzer, "Stop").press("Control+u");
  await analyzer.and(local.locator(".space-analyzer-right")).waitFor();
  await button(analyzer, "Stop").waitFor();
  assert.equal(await local.evaluate(() => window.spaceCalls.filter(({ command }) => command === "scan_local_space").length), rootsBeforeSwap);
  await button(analyzer, "Stop").press("Control+u");
  await analyzer.and(local.locator(".space-analyzer-left")).waitFor();
  await button(analyzer, "Stop").click();
  await analyzer.getByRole("status").getByText("Partial results").waitFor();
  assert.ok(await local.evaluate(() => window.spaceCalls.some(({ command }) => command === "cancel_space_scan")));
  await local.evaluate(() => { window.holdSpace = false; });
  await button(analyzer, "Rescan").click();
  await local.evaluate(() => window.finishOldSpace());
  await finished(analyzer);
  await row(analyzer, "branch").dblclick();
  await row(analyzer, "sub").waitFor();
  assert.equal(await row(analyzer, "stale.dat").count(), 0);
  await local.keyboard.press("Escape");
  await analyzer.waitFor({ state: "hidden" });
  await local.evaluate(() => { window.failSpaceRoot = true; });
  await button(left, "Analyze space").click();
  await analyzer.getByRole("alert").getByText(/Could not scan the folder/).waitFor();
  await local.close();

  const busyVolume = await fixture(browser, "standard");
  await busyVolume.clock.install();
  await busyVolume.evaluate(() => { window.holdVolumeScan = true; });
  await busyVolume.locator("#left-files").press("Control+l");
  const disk = busyVolume.getByRole("region", { name: "Disk information", exact: true });
  await button(disk, "Scan volume").waitFor();
  await busyVolume.evaluate(() => {
    window.__TAURI_INTERNALS__.metadata = { currentWindow: { label: "main" }, currentWebview: { label: "main" } };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.isTauri = true;
  });
  await button(disk, "Scan volume").click();
  const volume = busyVolume.locator(".space-analyzer-right");
  await button(volume, "Tree").click();
  await row(volume, "already-scanned.dat").waitFor();
  const volumeRoot = "C:\\fixture\\mount";
  const branch = row(volume, "Temp");
  await branch.dblclick();
  const watchedFolder = volumeRoot + "\\Temp";
  const scanCalls = () => busyVolume.evaluate(() => window.spaceCalls.filter(({ command }) =>
    command === "scan_local_space" || command === "cancel_space_scan"));
  const initialScan = [{ command: "scan_local_space", root: volumeRoot }];
  assert.deepEqual(await scanCalls(), initialScan);
  for (let change = 0; change < 3; change++) {
    await busyVolume.evaluate((path) => window.notifySpaceFolder(path), watchedFolder);
    await busyVolume.clock.runFor(220);
    assert.deepEqual(await scanCalls(), initialScan);
    assert.equal(await row(volume, "already-scanned.dat").count(), 1);
  }
  const otherPane = pane(busyVolume, "left");
  await button(otherPane, "Locations for left pane").click();
  await pickSource(sourcePicker(busyVolume, "left"), "Downloads");
  await button(otherPane, "Tree").click();
  async function createOutsideFolder(name) {
    await busyVolume.locator("#left-files").press("F7");
    const newFolder = busyVolume.getByRole("dialog", { name: "New folder", exact: true });
    await newFolder.getByLabel("Name", { exact: true }).fill(name);
    await button(newFolder, "Create").click();
    await otherPane.getByRole("tree", { name: "left files", exact: true }).getByText(name, { exact: true }).waitFor();
  }
  await createOutsideFolder("outside-scan");
  assert.deepEqual(await busyVolume.evaluate(() => window.spaceCalls.find(({ command }) => command === "create_folders")),
    { command: "create_folders", directory: "D:\\other" });
  await button(volume, "Stop").waitFor();
  assert.deepEqual(await scanCalls(), initialScan);
  await busyVolume.evaluate((path) => {
    window.notifySpaceFolder(path);
    window.finishVolumeScan();
  }, watchedFolder);
  await finished(volume);
  await branch.locator(".space-expand").click();
  await row(volume, "last-file.dat").getByText("8 KiB", { exact: true }).waitFor();
  await row(volume, "already-scanned.dat").getByText("4 KiB", { exact: true }).waitFor();
  await busyVolume.clock.runFor(220);
  assert.deepEqual(await scanCalls(), initialScan);
  const tree = volume.getByRole("treegrid");
  await branch.click();
  await tree.press("ArrowLeft");
  assert.equal(await branch.getAttribute("aria-expanded"), "false");
  await tree.press("ArrowRight");
  await row(volume, "last-file.dat").waitFor();
  await busyVolume.evaluate((path) => window.notifySpaceFolder(path), watchedFolder);
  await busyVolume.clock.runFor(220);
  assert.deepEqual(await scanCalls(), initialScan);
  await createOutsideFolder("after-scan");
  assert.deepEqual(await scanCalls(), initialScan);
  await row(volume, "last-file.dat").getByText("8 KiB", { exact: true }).waitFor();
  await busyVolume.evaluate(() => { window.holdVolumeScan = false; });
  await button(volume, "Rescan").click();
  await finished(volume);
  await row(volume, "root-only").waitFor();
  assert.deepEqual(await scanCalls(), [...initialScan, ...initialScan]);
  await busyVolume.close();
  console.log("Verified one volume pass despite tree navigation and file changes during and after the scan, and one more pass on Rescan.");

  for (const source of ["local", "unc", "mounted"]) {
    const page = await fixture(browser, "standard", source);
    const left = pane(page, "left");
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const chart = page.locator(".space-analyzer-right");
    const files = left.getByRole("listbox");
    const prior = await files.getAttribute("aria-activedescendant");
    await files.press("Control+l");
    await disk.getByText("Fixture disk", { exact: true }).waitFor();
    assert.equal(await disk.getAttribute("data-pane-side"), "right");
    assert.equal(await files.isVisible(), true);
    assert.equal(await disk.getByText(source === "mounted" ? "/mnt/samba" : source === "unc" ? "\\\\fixture\\storage" : "C:\\fixture\\mount", { exact: true }).count(), 1);
    assert.deepEqual(await page.evaluate(() => window.spaceCalls.map(({ command }) => command)), ["volume_information"]);
    const usage = source === "unc" ? "This source does not report filesystem capacity." : "25%";
    await disk.getByText(usage, { exact: true }).waitFor();
    if (source === "local") await page.evaluate(() => { window.spaceOperationFixture = { beta: "same.txt", hold: false }; });
    await button(disk, source === "local" ? "Scan volume" : "Scan share").click();
    await finished(chart);
    assert.equal(await button(chart, "Sunburst").getAttribute("aria-pressed"), "true");
    if (source !== "local") {
      await chart.getByRole("button", { name: /^root-only / }).waitFor();
      await button(chart, "Close").click();
      await files.waitFor();
      assert.equal(await files.getAttribute("aria-activedescendant"), prior);
      await page.close();
      continue;
    }
    assert.equal(await chart.locator(".sunburst-chart path[data-depth='1']").count(), 2);
    const matches = chart.getByRole("button", { name: /^same\.txt / });
    await matches.nth(0).click();
    const betaFile = matches.nth(1);
    await betaFile.press("Shift+F10");
    const menu = page.getByRole("menu", { name: "File actions", exact: true });
    await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
    const copy = page.getByRole("dialog", { name: "Copy", exact: true });
    assert.ok((await copy.locator("label[data-tooltip]").filter({ hasText: "same.txt" }).getAttribute("data-tooltip")).endsWith("\\beta"));
    await button(copy, "Cancel").click();
    assert.equal(await betaFile.evaluate((node) => node === document.activeElement), true);
    const [x, y] = await chart.locator(".sunburst-chart path[data-depth='1']").nth(1).evaluate((sector) => {
      const bounds = sector.getBoundingClientRect();
      for (let y = Math.ceil(bounds.top); y < bounds.bottom; y += 4) {
        for (let x = Math.ceil(bounds.left); x < bounds.right; x += 4) {
          if (document.elementFromPoint(x, y) === sector) return [x, y];
        }
      }
      throw new Error("The chart has no visible target for this sector.");
    });
    await page.mouse.click(x, y, { button: "right" });
    await menu.getByRole("menuitem", { name: "Show in other pane", exact: true }).click();
    await left.getByRole("option", { name: /^same\.txt/, selected: true }).waitFor();
    assert.equal(await button(chart, "Sunburst").getAttribute("aria-pressed"), "true");
    if (process.env.DIRLUME_SUNBURST_SCREENSHOT) await page.screenshot({ path: process.env.DIRLUME_SUNBURST_SCREENSHOT });
    await button(chart, "Sunburst").click();
    await button(left, "Analyze space").click();
    const leftChart = page.locator(".space-analyzer-left");
    await finished(leftChart);
    assert.equal(await button(leftChart, "Sunburst").getAttribute("aria-pressed"), "true");
    await button(leftChart, "Treemap").click();
    assert.equal(await button(chart, "Sunburst").getAttribute("aria-pressed"), "true");
    await page.reload();
    await finished(leftChart);
    await finished(chart);
    assert.equal(await button(leftChart, "Treemap").getAttribute("aria-pressed"), "true");
    await page.close();
  }

  for (const [source, diskBinding] of [["local"], ["mounted"], ["mac"], ["local", "previous-defaults"]]) {
    const page = await fixture(browser, "standard", source, diskBinding);
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const state = (side) => page.evaluate((side) => ({
      path: document.getElementById(`${side}-path`).dataset.path,
      current: document.querySelector(`#${side}-files [data-current="true"]`)?.dataset.tooltip,
    }), side);
    for (const [sourceSide, coveredSide, label] of [["left", "right", "Fixture disk"], ["right", "left", "Other fixture disk"]]) {
      const origin = pane(page, sourceSide).getByRole("listbox");
      const covered = pane(page, coveredSide).getByRole("listbox");
      await covered.locator(coveredSide === "left" ? '[data-tooltip="row-5"]' : '[data-tooltip="payload.dat"]').click();
      const originBefore = await state(sourceSide);
      const coveredBefore = await state(coveredSide);
      await origin.focus();
      await page.locator(`#${sourceSide}-pane.active`).waitFor();
      await page.keyboard.press("Control+l");
      await disk.getByText(label, { exact: true }).waitFor();
      const locks = disk.getByRole("region", { name: "Folder locks", exact: true });
      assert.equal(await locks.count(), source === "local" ? 1 : 0);
      assert.equal(await disk.getAttribute("data-pane-side"), coveredSide);
      assert.equal(await origin.isVisible(), true);
      assert.deepEqual(await state(sourceSide), originBefore);
      assert.deepEqual(await page.evaluate(() => window.spaceCalls.filter(({ command }) => command === "volume_information").at(-1)?.path), originBefore.path);
      await origin.press(source === "mac" ? "Meta+l" : "Control+l");
      await covered.waitFor();
      await disk.waitFor({ state: "hidden" });
      assert.deepEqual(await state(coveredSide), coveredBefore);
    }
    await button(pane(page, "right"), "Analyze space").click();
    const analyzer = page.locator(".space-analyzer-right");
    await finished(analyzer);
    await page.waitForFunction(() => document.activeElement?.closest(".space-analyzer-right"));
    const origin = pane(page, "left").getByRole("listbox");
    await origin.focus();
    await page.locator("#left-pane.active").waitFor();
    await page.keyboard.press("Control+l");
    await disk.waitFor();
    assert.equal(await disk.getAttribute("data-pane-side"), "right");
    await analyzer.waitFor({ state: "hidden" });
    await button(disk, "Close").press("Control+l");
    await analyzer.waitFor();
    assert.equal(await disk.count(), 0);
    await page.close();
  }

  {
    const page = await fixture(browser, "standard");
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const files = pane(page, "left").getByRole("listbox");
    await page.evaluate(() => { window.diskReadmeFixture = true; });
    await files.press("Control+l");
    await page.waitForFunction(() => window.finishOldReadme);
    const volume = disk.getByRole("region", { name: "Volume details" });
    await volume.getByText("Fixed drive", { exact: true }).waitFor();
    await volume.getByText("ABCD-1234", { exact: true }).waitFor();
    await volume.getByText("2 KiB", { exact: true }).waitFor();
    await volume.getByText("25%", { exact: true }).waitFor();
    const computer = disk.getByRole("region", { name: "This computer" });
    for (const text of ["FIXTURE-PC", "fixture-user", "Standard access", "16 GiB", "8 GiB"]) {
      await computer.getByText(text, { exact: true }).waitFor();
    }
    const memory = computer.getByRole("table", { name: "Memory", exact: true });
    const committed = memory.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Committed memory", exact: true }) });
    await committed.waitFor();
    assert.deepEqual(await committed.getByRole("cell").allTextContents(), ["25 GiB", "20 GiB", "—"]);
    const locks = disk.getByRole("region", { name: "Folder locks", exact: true });
    const lockScan = (mode) => page.evaluate((mode) => { window.folderLockFixture = mode; }, mode);
    const emptyLocks = locks.getByText("Windows found no processes using these files.", { exact: true });
    const retry = button(locks, "Check again");
    assert.equal(await page.evaluate(() => window.spaceCalls.some(({ command }) => command === "locking_processes")), false);
    await lockScan("held");
    await button(locks, "Check for locks").click();
    const processes = locks.getByRole("table", { name: "Locking processes", exact: true });
    await processes.getByRole("rowheader", { name: "Fixture editor", exact: true }).waitFor();
    assert.deepEqual(await processes.getByRole("cell").allTextContents(), ["713", "C:\\Very long folder name\\App\\editor.exe"]);
    await lockScan("empty");
    await retry.click();
    await emptyLocks.waitFor();
    assert.equal(await processes.count(), 0);
    await lockScan("incomplete");
    await retry.click();
    await locks.getByText("Only some files could be checked.", { exact: true }).waitFor();
    assert.equal(await emptyLocks.count(), 0);
    await lockScan("failure");
    await retry.click();
    await locks.getByRole("alert").filter({ hasText: "Fixture denied the scan." }).waitFor();
    await lockScan("wait");
    await retry.click();
    await page.waitForFunction(() => window.finishFolderLock);
    assert.equal(await button(locks, "Checking for locks…").isDisabled(), true);
    await files.locator('[data-tooltip="branch"]').dblclick();
    const readme = disk.getByRole("region", { name: "Folder README" });
    const preview = readme.locator("pre[aria-label='README preview']");
    await preview.waitFor();
    assert.equal(await preview.textContent(), "# Nested README preview");
    await readme.getByText("Only the beginning of this README is shown.", { exact: true }).waitFor();
    await page.evaluate(() => window.finishOldReadme());
    assert.equal(await readme.getByText("Stale README", { exact: true }).count(), 0);
    const folder = await page.locator("#left-path").getAttribute("data-path");
    await locks.getByText(folder, { exact: true }).waitFor();
    await page.evaluate(() => window.finishFolderLock());
    await button(locks, "Check for locks").waitFor();
    await lockScan("held");
    await button(locks, "Check for locks").click();
    await processes.getByRole("rowheader", { name: "Fixture editor", exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.spaceCalls.filter(({ command }) => command === "locking_processes").at(-1)?.paths), [folder]);
    await page.setViewportSize({ width: 630, height: 520 });
    await page.evaluate(() => document.documentElement.style.setProperty("--font-zoom-ui", "21px"));
    await readme.getByRole("button", { name: "Open README in Viewer", exact: true }).scrollIntoViewIfNeeded();
    const content = disk.locator(".disk-content");
    assert.ok(await content.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    await button(readme, "Open README in Viewer").click();
    await page.waitForFunction((folder) => window.spaceCalls.some(({ command, directory, name }) =>
      command === "read_text" && directory === folder && name === "README.txt"), folder);
    await page.close();
  }

  for (const source of ["local", "mounted"]) {
    const page = await fixture(browser, "standard", source);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => { window.diskReadmeFixture = "markdown"; });
    await pane(page, "left").getByRole("listbox").press("Control+l");
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const readme = disk.getByRole("region", { name: "Folder README" });
    const preview = readme.locator(".markdown[aria-label='README preview']");
    await preview.getByRole("heading", { name: "Folder guide", level: 1 }).waitFor();
    assert.equal(await preview.locator("strong").textContent(), "Important");
    assert.equal(await preview.getByRole("listitem").textContent(), "First step");
    assert.equal(await preview.getByRole("cell", { name: "Two" }).count(), 1);
    assert.equal((await preview.locator("pre code").textContent()).trim(), "example");
    const height = await preview.evaluate((node) => node.clientHeight);
    await page.setViewportSize({ width: 1440, height: 1200 });
    assert.ok(await preview.evaluate((node, previousHeight) =>
      node.clientHeight > previousHeight + 150 && node.scrollHeight > node.clientHeight, height));
    const notice = readme.getByText("Only the beginning of this README is shown.");
    assert.ok(await notice.evaluate((node) => {
      const content = node.closest(".disk-content");
      return Math.abs(content.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom -
        parseFloat(getComputedStyle(content).paddingBottom)) <= 2;
    }));
    await button(readme, "Open README in Viewer").click();
    await page.waitForFunction(() => window.spaceCalls.some(({ command, name }) => command === "read_text" && name === "README.md"));
    await page.close();
  }

  for (const binding of ["Ctrl+Alt+L", null]) {
    const page = await fixture(browser, "standard", "local", binding);
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const origin = pane(page, "left").getByRole("listbox");
    await origin.press("Control+l");
    assert.equal(await disk.count(), 0);
    await origin.press("Control+Alt+l");
    if (binding) {
      await disk.getByText("Fixture disk", { exact: true }).waitFor();
      assert.equal(await disk.getAttribute("data-pane-side"), "right");
      await origin.press("Control+Alt+l");
      await disk.waitFor({ state: "hidden" });
    } else assert.equal(await disk.count(), 0);
    await page.close();
  }

  const dense = await fixture(browser, "standard");
  await dense.evaluate(() => { window.denseTreemap = true; });
  await button(pane(dense, "left"), "Analyze space").click();
  const denseAnalyzer = dense.getByRole("region", { name: "Space Analyzer", exact: true });
  await finished(denseAnalyzer);
  await checkTreemapLabels(dense, denseAnalyzer);
  await dense.close();

  for (const [layout, source, label] of [["twin", "local", "Analyze volume"], ["classic", "unc", "Analyze share"], ["standard", "mounted", "Analyze share"]]) {
    const page = await fixture(browser, layout, source);
    await page.setViewportSize({ width: 600, height: 500 });
    const right = pane(page, "right");
    const rightFiles = right.getByRole("listbox", { name: "right files" });
    await rightFiles.getByRole("option", { name: /^payload.dat/ }).click();
    await rightFiles.press("Insert");
    await right.locator(".pane-marked").getByText(/1 marked/).waitFor();
    for (const side of ["left", "right"]) {
      const footer = pane(page, side).locator(".pane-footer");
      assert.equal(await footer.locator(":scope > .pane-status-line").count(), 1);
      assert.ok(await footer.locator(".pane-counts").getAttribute("data-tooltip"));
      assert.equal(await footer.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    }
    await page.setViewportSize({ width: 1120, height: 760 });
    await pane(page, "right").locator("summary[aria-label='Analysis scope']").click();
    await pane(page, "right").getByRole("button", { name: new RegExp("^" + label) }).click();
    await row(page.getByRole("region", { name: "Space Analyzer" }), "root-only").waitFor();
    const call = await page.evaluate(() => window.spaceCalls.find((item) => item.command === "scan_local_space"));
    assert.equal(call.root, { local: "C:\\fixture\\mount", unc: "\\\\fixture\\storage", mounted: "/mnt/samba" }[source]);
    await page.close();
  }

  for (const [source, names] of [["mounted", ["/", "mnt", "samba", "open"]], ["mac", ["/", "Users", "fixture", "open"]],
    ["deep-mounted", ["/", "mnt", "samba", "demo", "reports", "archive", "open"]],
    ["long", ["C:", "A long directory with many characters", "Demo", "Reports", "Archive", "open"]]]) {
    const page = await fixture(browser, "standard", source);
    await page.setViewportSize({ width: 2000, height: 760 });
    if (source === "long" || source === "deep-mounted") {
      const path = await page.locator("#left-path").getAttribute("data-path");
      const address = await editPaneAddress(page, "right");
      await address.fill(path);
      await address.press("Enter");
      for (const side of ["left", "right"]) {
        const bar = page.locator(`#${side}-path .address-breadcrumbs`);
        await bar.getByText("open", { exact: true }).waitFor();
        await button(bar, "Show parent folders").waitFor({ state: "hidden" });
        assert.deepEqual(await bar.locator(".address-ancestor:not([hidden]) > button, .address-current").allTextContents(), names);
      }
    }
    await button(pane(page, "left"), "Analyze space").click();
    const target = page.getByRole("region", { name: "Space Analyzer", exact: true });
    await finished(target);
    for (const view of ["Tree", "Treemap", "Sunburst"]) {
      await button(target, view).click();
      await assertBreadcrumbs(target, names);
    }
    if (source === "long" || source === "deep-mounted") {
      const bar = target.locator(".space-target .address-breadcrumbs");
      await bar.evaluate((node) => { node.style.width = "240px"; });
      const hidden = button(bar, "Show parent folders");
      await hidden.press("Enter");
      const menu = bar.locator(".address-parents");
      await menu.getByRole("button", { name: names[0], exact: true }).waitFor();
      assert.equal(await bar.locator(".address-current").textContent(), "open");
      await hidden.press("Escape");
      assert.ok(await target.isVisible() && await hidden.evaluate((node) => document.activeElement === node));
      await bar.evaluate((node) => { node.style.width = ""; });
      await assertBreadcrumbs(target, names);
    }
    await page.close();
  }

  for (const [menu, profile, source, label] of [
    ["NetBox", "FTP fixture", "ftp", "Analyze connection root"],
    ["NetBox", "SFTP fixture", "ssh", "Analyze connection root"],
    ["Remote computers", "Server fixture", "server", "Analyze share"],
  ]) {
    const page = await fixture(browser, "twin", source);
    const left = pane(page, "left");
    await openSource(page, menu, profile);
    if (source === "server") await left.getByRole("option", { name: /^open/ }).dblclick();
    await left.getByRole("option", { name: /^nested/ }).waitFor();
    await page.evaluate(() => { window.spaceCalls = []; });
    await button(left, "Analyze space").click();
    const remote = page.getByRole("region", { name: "Space Analyzer", exact: true });
    await finished(remote);
    await remote.getByRole("status").getByText("Partial results").waitFor();
    if (source === "server") assert.equal(await remote.getByRole("combobox", { name: "Size metric" }).inputValue(), "allocated");
    else await remote.getByText("File size", { exact: true }).waitFor();
    await row(remote, "broken").getByText("Unavailable").waitFor();
    if (source === "ftp") {
      await button(remote, "Treemap").click();
      await remote.getByRole("button", { name: /^nested, 1\.2\d* KiB$/ }).hover();
      await page.locator(".app-tooltip").getByText(/^nested, 1\.2\d* KiB$/).waitFor();
      await button(remote, "Tree").click();
      await assertBreadcrumbs(remote, ["NetBox", "fixture", "open"]);
      await page.evaluate(() => { window.spaceFailure = "Connection reset by peer"; });
      await button(remote, "Rescan").click();
      await remote.getByRole("alert").filter({ hasText: "Reconnect and rescan." }).waitFor();
      await row(remote, "nested").getByText(/1\.2\d* KiB/).waitFor();
      await page.evaluate(() => { window.spaceFailure = ""; });
      await button(remote, "Rescan").click();
      await remote.getByRole("alert").waitFor({ state: "hidden" });
      await finished(remote);
      await assertBreadcrumbs(remote, ["NetBox", "fixture", "open"]);
    }
    await row(remote, "nested").dblclick();
    await row(remote, "remote.dat").click();
    await button(remote, "Show in other pane").click();
    await pane(page, "right").getByRole("option", { name: /^remote.dat/, selected: true }).waitFor();
    assert.equal(await remote.isVisible(), true);
    const calls = await page.evaluate(() => window.spaceCalls);
    assert.ok(calls.length > 0);
    assert.ok(calls.every((call) => call.segments?.[0] === "open"));
    await button(remote, "Close").click();
    await left.locator("summary[aria-label='Analysis scope']").click();
    await left.getByRole("button", { name: new RegExp("^" + label) }).click();
    await row(remote, "outside-root").waitFor();
    await page.close();
  }

  {
    const page = await fixture(browser, "standard", "sftp");
    const left = pane(page, "left");
    const files = left.getByRole("listbox");
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    const unavailable = disk.getByText("This source does not report filesystem capacity.", { exact: true });
    await openSource(page, "NetBox", "SFTP fixture");
    await files.getByRole("option", { name: /^nested/ }).waitFor();
    await files.press("Control+l");
    await disk.getByRole("heading", { name: "SFTP", exact: true }).waitFor();
    await disk.getByText("32 GiB", { exact: true }).waitFor();
    await disk.getByText("20 GiB", { exact: true }).waitFor();
    assert.equal(await disk.getAttribute("data-pane-side"), "right");
    await files.getByRole("option", { name: /^nested/ }).dblclick();
    await unavailable.waitFor();
    assert.equal(await disk.getByText("32 GiB", { exact: true }).count(), 0);
    await page.evaluate(() => { window.waitDiskSpace = true; });
    await files.getByRole("option", { name: /^\.\./ }).dblclick();
    await page.waitForFunction(() => window.finishDiskSpace);
    await disk.getByText("Reading disk information…", { exact: true }).waitFor();
    await openSource(page, "NetBox", "FTP fixture");
    await disk.getByRole("heading", { name: "FTP", exact: true }).waitFor();
    await unavailable.waitFor();
    await page.evaluate(() => window.finishDiskSpace());
    assert.equal(await disk.getByText("32 GiB", { exact: true }).count(), 0);
    await openSource(page, "Remote computers", "Server fixture");
    await disk.getByRole("heading", { name: "Dirlume Server", exact: true }).waitFor();
    await disk.getByText("64 GiB", { exact: true }).waitFor();
    assert.equal(await disk.getByRole("region", { name: "This computer" }).count(), 0);
    await files.press("Control+l");
    await disk.waitFor({ state: "hidden" });
    await page.evaluate(() => { window.diskSpaceFailure = true; window.waitDiskSpace = false; });
    await openSource(page, "NetBox", "SFTP fixture");
    await files.press("Control+l");
    await disk.getByRole("alert").filter({ hasText: "Storage request failed." }).waitFor();
    assert.ok(await files.isVisible());
    await button(left, "Locations for left pane").click();
    await pickSource(sourcePicker(page, "left"), "Collections");
    await disk.getByRole("heading", { name: "Collections", exact: true }).waitFor();
    await disk.getByText("This location does not represent a single filesystem.", { exact: true }).waitFor();
    await page.close();
  }

  {
    const page = await fixture(browser, "standard", "mounted");
    await page.evaluate(() => { window.diskSmbFixture = true; });
    const address = await editPaneAddress(page, "right");
    await address.fill("smb://fixture/storage/open");
    await address.press("Enter");
    const files = pane(page, "right").getByRole("listbox");
    await files.getByRole("option", { name: /^nested/ }).waitFor();
    await files.press("Control+l");
    const disk = page.getByRole("region", { name: "Disk information", exact: true });
    await disk.getByText("128 GiB", { exact: true }).waitFor();
    assert.equal(await disk.getAttribute("data-pane-side"), "left");
    assert.equal(await disk.getByRole("region", { name: "This computer" }).count(), 0);
    const request = await page.evaluate(() => window.spaceCalls.find(({ command }) => command === "volume_information"));
    assert.equal(request.smbUri, "smb://fixture/storage/open");
    await page.close();
  }
  for (const source of ["mac", "mounted"]) {
    const page = await fixture(browser, "standard", source);
    await page.evaluate(() => { window.spaceOperationFixture = { beta: "same.txt" }; });
    const left = pane(page, "left");
    const right = pane(page, "right");
    await button(right, "Locations for right pane").click();
    await pickSource(sourcePicker(page, "right"), "Downloads");
    await button(left, "Analyze space").click();
    const analyzer = page.getByRole("region", { name: "Space Analyzer", exact: true });
    const tree = analyzer.getByRole("treegrid");
    const root = row(tree, "open");
    const alpha = row(tree, "alpha");
    const beta = row(tree, "beta");
    await alpha.dblclick();
    await beta.dblclick();
    const duplicate = row(tree, "same.txt");
    await duplicate.nth(1).waitFor();
    await duplicate.nth(1).click();
    assert.equal(await analyzer.locator(".address-current").textContent(), "beta");
    await button(analyzer.locator(".space-target"), "open").click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "treegrid");
    assert.equal(await root.getAttribute("data-current"), "true");
    assert.equal(await duplicate.count(), 2);
    const rightFiles = right.getByRole("listbox");
    const rightSelection = await rightFiles.getAttribute("aria-activedescendant");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.id === "right-files");
    assert.equal(await rightFiles.getAttribute("aria-activedescendant"), rightSelection);
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "treegrid");
    if (source === "mounted") {
      await button(right, "Analyze space").click();
      const rightAnalysis = page.locator(".space-analyzer-right");
      await finished(rightAnalysis);
      assert.equal(await page.locator(".space-analyzer-left").isVisible(), true);
      assert.equal(await rightAnalysis.locator(".address-current").textContent(), "other");
      await button(rightAnalysis, "Close").click();
      await rightFiles.waitFor();
    }
    const markModifier = process.platform === "darwin" ? "Meta" : "Control";
    await duplicate.nth(0).click({ modifiers: [markModifier] });
    await duplicate.nth(1).click({ modifiers: [markModifier] });
    assert.equal(await tree.locator(".marked").count(), 2);
    await page.keyboard.press("ArrowUp");
    assert.equal(await beta.getAttribute("data-current"), "true");
    await tree.press("F5");
    const copy = page.getByRole("dialog", { name: "Copy", exact: true });
    await copy.getByText("2 selected items", { exact: true }).waitFor();
    await button(copy, "Cancel").click();
    await alpha.click();
    await duplicate.nth(1).click({ modifiers: ["Shift"] });
    assert.equal(await tree.locator(".marked").count(), 4);
    await tree.press("F5");
    await copy.getByText("2 selected items", { exact: true }).waitFor();
    await button(copy, "Cancel").click();
    await root.click();
    await tree.press("F6");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await duplicate.nth(1).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "File actions", exact: true });
    await menu.getByRole("menuitem", { name: "Rename or move" }).waitFor();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.equal(await tree.evaluate((element) => document.activeElement === element), true);
    await tree.press("F5");
    assert.equal(await copy.getByRole("combobox", { name: "Destination" }).inputValue(), "/other");
    await button(copy, "Cancel").click();
    await tree.press("F8");
    const recycle = page.getByRole("dialog").filter({ has: button(page, "Move to Trash") });
    await button(recycle, "Cancel").click();
    await tree.press("Shift+Delete");
    const remove = page.getByRole("dialog", { name: "Delete permanently", exact: true });
    await button(remove, "Cancel").click();
    assert.equal(await duplicate.count(), 2);
    await tree.press("F6");
    const move = page.getByRole("dialog", { name: "Rename or move", exact: true });
    const dest = move.getByRole("combobox", { name: "Destination" });
    assert.equal(await dest.inputValue(), "/other");
    const basedir = source === "mac" ? "/Users/fixture/open" : "/mnt/samba/open";
    await dest.fill(basedir + "/beta/new.txt");
    await button(move, "Move").click();
    await move.waitFor({ state: "hidden" });
    const transfer = await page.evaluate(() => window.spaceCalls.find(({ command }) => command === "transfer_item").request);
    assert.deepEqual(transfer.source, { kind: "local", directory: basedir + "/beta", name: "same.txt" });
    assert.equal(await row(tree, "new.txt").count(), 0);
    assert.equal(await duplicate.count(), 2);
    assert.equal(await tree.evaluate((element) => document.activeElement === element), true);
    await button(analyzer, "Rescan").click();
    await row(tree, "new.txt").waitFor();
    await finished(analyzer);
    assert.equal(await duplicate.count(), 1);
    assert.equal(await alpha.getAttribute("aria-expanded"), "true");
    assert.equal(await beta.getAttribute("aria-expanded"), "true");
    await button(right, "Locations for right pane").click();
    await button(right, "NetBox").click();
    await right.getByRole("option", { name: /^FTP fixture/ }).waitFor();
    await row(tree, "new.txt").click();
    await tree.press("F5");
    assert.equal(await copy.getByRole("combobox", { name: "Destination" }).inputValue(), "");
    await button(copy, "Cancel").click();
    if (source === "mounted") {
      await button(page, "Options").click();
      const options = page.getByRole("dialog", { name: "Options", exact: true });
      await button(options, "Keyboard shortcuts").click();
      await button(options, "Change F5 for Copy").click();
      await options.getByRole("textbox", { name: "New shortcut to replace F5 for Copy" }).press("Control+Shift+F5");
      await button(options, "Done").click();
      await row(tree, "new.txt").click();
      await tree.press("F5");
      assert.equal(await copy.count(), 0);
      await tree.press("Control+Shift+F5");
      await button(copy, "Cancel").click();
    }
    await page.close();
  }
  console.log("Verified pane controls, metric bars, treemap, scan cancellation, provider scopes, and path-based local tree actions.");
} finally {
  await browser.close();
}
