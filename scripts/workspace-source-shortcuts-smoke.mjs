import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openCommandTools, openMainMenu } from "./menu-header-smoke.mjs";
import { openSourceSubmenu, pickSource } from "./pane-source-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [client, userAgent] of [
    ["Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"],
    ["Ubuntu", "Mozilla/5.0 (X11; Linux x86_64)"],
    ["macOS", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 760 }, userAgent });
    page.setDefaultTimeout(5000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    const windows = client === "Windows";
    if (windows) await page.clock.install();
    const home = windows ? "C:\\fixture" : "/fixture";
    const bookmark = home + (windows ? "\\bookmarked" : "/bookmarked");
    const downloads = home + (windows ? "\\downloads" : "/downloads");
    await page.addInitScript(({ home, bookmark, downloads }) => {
      localStorage.removeItem("dirlume.workspace.v1");
      const groups = Array.from({ length: 10 }, () => []);
      groups[7] = [{ title: "Old desktop shortcut", path: "/Files", remote: {
        kind: "server", id: "old-share", name: "Old desktop pairing", profileId: "legacy-pair",
      } }];
      groups[8] = [{ title: "Bookmark", path: bookmark }];
      groups[9] = [...groups[8], { title: "Downloads folder", path: downloads }];
      groups[6] = Array.from({ length: 18 }, (_, index) => ({
        title: `Saved location ${index + 1}`,
        path: `/fixtures/${"a-long-folder-name/".repeat(5)}${index + 1}`,
        remote: { kind: "ssh", id: "fixture-sftp", name: "Remote workspace" },
      }));
      localStorage.setItem("dirlume.folder-shortcuts.v1", JSON.stringify(groups));
      localStorage.setItem("dirlume.remote-connections", JSON.stringify([
        { id: "legacy-pair", kind: "server", label: "Old desktop pairing", credential: "old-pairing-credential", lan: true },
      ]));
      localStorage.setItem("dirlume.recent-locations.v1", JSON.stringify([
        { kind: "server", profileId: "legacy-pair", name: "Old desktop folder", source: "Old desktop pairing", segments: ["Files"] },
      ]));
      const paired = [{ id: "paired:test", name: "Dirlume test PC", online: true }];
      const file = { name: "note.txt", directory: false, link: false, hidden: false, size: 4, modified: null };
      const listing = { entries: [file], omitted: 0 };
      const archiveListing = { ...listing, entries: [{ ...file, name: "nested", directory: true }] };
      const gib = 1024 ** 3;
      const drive = (name, total, available) => ({ name, total: total == null ? null : total * gib, available: available == null ? null : available * gib });
      const pairedDrives = () => [drive("Files", 200, window.fixtureFree ?? 50), drive("Full disk", 100, 0), drive("Older disk", null, null)];
      const remoteListing = (segments) => segments.length === 1
        ? { ...listing, entries: [{ ...file, name: "nested", directory: true }, file] } : listing;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command, args = {}) => {
          switch (command) {
            case "locations": return [{ label: "Home", userFolder: true, path: home }, { label: "Downloads", userFolder: true, path: downloads },
              ...JSON.parse(sessionStorage.getItem("source-drive-fixture") ?? "[]")];
            case "user_folders": return sessionStorage.getItem("extra-user-folder") === "yes"
              ? [{ label: "Vidéos", userFolder: true, path: bookmark }]
              : [{ label: "Home", userFolder: true, path: home }, { label: "Downloads", userFolder: true, path: downloads }];
            case "server_profile_fingerprints":
              return { "duplicate-server": "first", "saved-first": "first", "saved-second": "second" };
            case "remove_server_invitation":
              (window.removedServerCredentials ??= []).push(args.credential);
              return null;
            case "list_directory": return { path: args.path, parent: null, ...listing,
              entries: sessionStorage.getItem("collection-extension-fixture")
                ? ["a.md", "longer-filename.md", ".editorconfig", "LICENSE"].map((name) => ({ ...file, name }))
                : sessionStorage.getItem("archive-drive-fixture") ? [{ ...file, name: "drive-selection.zip" }, file] : listing.entries };
            case "open_archive": return { id: 41, path: args.path, parent: downloads, canAdd: true, writable: true, listing: archiveListing };
            case "list_archive": return args.segments.length ? listing : archiveListing;
            case "disk_space": return { total: 10 * gib, available: 4 * gib };
            case "list_processes": return [];
            case "read_text": return { text: window.collectionEdit?.text ?? "Test", encoding: "utf8" };
            case "save_text": window.collectionEdit = args; return null;
            case "operate":
              if (args.operation.kind === "open") window.collectionOpen = { directory: args.directory, name: args.operation.name };
              return null;
            case "scan_local_space":
              args.output.onmessage({ kind: "start", strategy: "walk" });
              args.output.onmessage({ kind: "batch", changes: [
                { parent: 0, name: file.name, directory: false, size: file.size, allocated: 8, shared: false },
                { closed: 0, partial: false, error: null },
              ] });
              args.output.onmessage({ kind: "finished" });
              return;
            case "git_repository": return { root: home, name: "Fixture", headRef: null, head: null, branches: [] };
            case "git_pane_location": return [args.path, ""];
            case "git_pane_status":
              if (sessionStorage.getItem("collection-extension-fixture")) throw "notRepository";
              return { root: args.source.directory, prefix: "", head: null, headRef: null, metadata: null, changes: [] };
            case "git_history": return { commits: [], nextOffset: null };
            case "ftp_profiles": return [{ id: "ftp", label: "FTP fixture", host: "fixture", port: 21 }];
            case "ssh_profiles": return [{ id: "ssh", label: "SSH creation fixture", host: "fixture", port: 22 }];
            case "connect_ftp": return { id: 1, address: "fixture", origin: "ftp://fixture", segments: ["nested"], listing };
            case "list_ftp": return listing;
            case "connect_ssh": return { kind: "connected", id: 9, address: "fixture", origin: "sftp://fixture",
              segments: ["nested"], listing };
            case "list_ssh": return { ...listing, elevated: false };
            case "read_ftp_text":
            case "read_ssh_text": return { text: "", encoding: "utf8", revision: "fixture" };
            case "create_ftp_folder":
            case "create_ftp_text_file":
            case "create_ssh_folder":
            case "create_ssh_text_file":
              (window.remoteCreates ??= []).push({ command, segments: args.segments, encoding: args.encoding, pathDepth: args.pathDepth,
                elevated: args.sudoPassword !== undefined });
              if (command.startsWith("create_ssh") && args.sudoPassword === undefined) throw "SSH permission denied.";
              return null;
            case "computer_name": return "This test PC";
            case "lan_pairing_status": return { available: [], paired, writable: false, attempt: null };
            case "list_lan_paired_peers": return paired.map((peer) => ({ ...peer, online: !window.fixturePickerOffline }));
            case "lan_group_status": return {
              active: Boolean(window.fixtureLanGroup), remembered: Boolean(window.fixtureLanGroup || window.fixtureSavedGroup),
              writable: Boolean(window.fixtureGroupWritable), storageError: null,
            };
            case "set_lan_group_writable": window.fixtureGroupWritable = args.writable; return null;
            case "start_lan_group":
              window.fixtureLanGroup = args.code ?? "generated";
              window.fixtureGroupWritable = false;
              return { active: true, remembered: true, writable: false, storageError: null };
            case "copy_lan_group_code": return null;
            case "leave_lan_group":
              window.fixtureLanGroup = null;
              window.fixtureSavedGroup = false;
              return { active: false, remembered: false, writable: false, storageError: null };
            case "list_lan_group_peers": return window.fixtureLanGroup ?
              [{ id: "group-peer", name: "Group test PC", online: true }] : [];
            case "list_lan_group_drives":
              if (args.peer !== "paired:test") return pairedDrives();
              if (args.reconnect) {
                window.fixtureReconnects = (window.fixtureReconnects ?? 0) + 1;
                const recovered = await new Promise((done) => { window.finishReconnect = done; });
                delete window.finishReconnect;
                if (!recovered) throw "Check that Dirlume is running on that computer and try again.";
                window.fixturePickerError = false;
                window.fixturePickerOffline = false;
              }
              if (window.fixturePickerError) throw "Could not connect to the file server.";
              if (window.fixturePickerTyped) return [
                { ...drive("Vidéos", 777, 222), userFolder: true },
                drive("Documents", 777, 222),
                { ...drive("Data C:", 99999, 88888), userFolder: false },
                { ...drive("Home", 777, 222), userFolder: false },
              ];
              return [...pairedDrives(), ...Array.from({ length: window.fixturePickerDriveCount ?? 0 },
                (_, index) => drive("Shared drive " + (index + 1), 100, 20))];
            case "connect_lan_group_peer":
              if (args.peer === "paired:test") {
                window.dirlumeDrive = args.segments;
                return { id: 8, address: "fixture", origin: "https://fixture", share: args.peer, listing: remoteListing(args.segments) };
              }
              window.groupTarget = { peer: args.peer, segments: args.segments };
              return { id: 10, address: "fixture", origin: "https://fixture", share: "group", listing: remoteListing(args.segments) };
            case "change_lan_item":
              if (!window.fixturePeerAllowsCreate) throw "The remote computer allows read access only.";
              window.lastLanChange = args;
              return null;
            case "read_server_text": return { text: "", encoding: "utf8", revision: "remote-start" };
            case "save_lan_text": window.savedLanText = args; return "remote-saved";
            case "list_server": return remoteListing(args.segments);
            case "transfer_item":
              window.transferCalls = (window.transferCalls ?? 0) + 1;
              window.lastTransfer = args.request;
              return { kind: "completed" };
            case "prepare_collection_folders":
              window.collectionFolders = args;
              return null;
            case "list_connected_computer_drives":
              if (window.deferCapacity) {
                window.deferCapacity = false;
                return new Promise((resolve) => { window.finishCapacity = () => resolve([drive("Files", 800, 700)]); });
              }
              return pairedDrives();
            case "file_icons": return args.items.map(() => null);
            default: return null;
          }
        },
      };
    }, { home, bookmark, downloads });

    const button = (scope, name) => scope.getByRole("button", { name, exact: true });
    const files = (side) => page.locator(`#${side}-files`);
    const pane = (side) => page.getByRole("region", { name: `${side} pane`, exact: true });
    const sources = (side) => page.getByRole("group", { name: `${side === "left" ? "Left" : "Right"} pane sources`, exact: true });
    const opposite = (side) => side === "left" ? "right" : "left";
    const sourceKey = (side) => side === "left" ? "Alt+F1" : "Alt+F2";
    const initialPath = (side) => side === "left" ? home : downloads;
    const folderPicker = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
    async function pressBookmark(digit) {
      await page.keyboard.down("ControlRight");
      try { await page.keyboard.press(`Digit${digit}`); }
      finally { await page.keyboard.up("ControlRight"); }
    }
    async function waitForPath(side, path) {
      await page.waitForFunction(({ side, path }) => document.getElementById(`${side}-path`)?.dataset.path === path &&
        document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false", { side, path });
    }
    await page.goto("http://dirlume.test/");
    await waitForPath("left", home);
    assert.equal(await button(page.locator(".topbar"), "Connect").count(), 0);

    async function waitForFocus(target) {
      await page.waitForFunction((element) => document.activeElement === element && element.matches(":focus-visible"), await target.elementHandle());
    }
    const copy = page.getByRole("dialog", { name: "Copy", exact: true });
    for (const side of ["left", "right"]) {
      await waitForPath(side, initialPath(side));
      await files(side).getByRole("option", { name: /^note\.txt/ }).click();
      await files(side).press("F5");
      const destination = copy.getByRole("combobox", { name: "Destination", exact: true });
      assert.equal(await destination.inputValue(), initialPath(opposite(side)));
      await waitForFocus(button(copy, "Copy"));
      assert.equal(await page.evaluate(() => window.transferCalls ?? 0), 0);
      await page.keyboard.press("Escape");
      await copy.waitFor({ state: "hidden" });
    }
    await files("right").press(sourceKey("right"));
    await button(sources("right"), "NetBox").click();
    await files("right").getByRole("option", { name: /^FTP fixture/ }).waitFor();
    await files("left").getByRole("option", { name: /^note\.txt/ }).click();
    await files("left").press("F5");
    const emptyDestination = copy.getByRole("combobox", { name: "Destination", exact: true });
    await waitForFocus(emptyDestination);
    assert.equal(await emptyDestination.inputValue(), "");
    assert.equal(await button(copy, "Copy").isDisabled(), true);
    await emptyDestination.fill(downloads);
    await waitForFocus(emptyDestination);
    await button(copy, "Cancel").click();
    assert.equal(await page.evaluate(() => window.transferCalls ?? 0), 0);
    await files("right").press(sourceKey("right"));
    await pickSource(sources("right"), "Downloads");
    await waitForPath("right", downloads);

    async function checkSourcePicker(side) {
      const menu = sources(side);
      await menu.getByRole("button", { name: "Collections", exact: true }).waitFor();
      await menu.locator('.location-source-group button[data-tooltip-action="NetBox"][data-tooltip-shortcut="2"]').waitFor();
      const root = menu.locator(".pane-source-popup:not(.pane-source-submenu)");
      const columns = (popup) => popup.locator(".source-columns > span").allTextContents();
      const sizes = (row) => row.locator(".source-size");
      const width = (popup) => popup.evaluate((element) => element.getBoundingClientRect().width);
      const rootWidth = await width(root);
      assert.deepEqual(await columns(root), ["Name", "Free", "Total", "Key"]);
      const remoteTrigger = button(root, "Remote computers");
      assert.equal(await remoteTrigger.locator("kbd").textContent(), "4");
      assert.equal(await remoteTrigger.locator(".source-chevron").count(), 1);
      assert.deepEqual(await sizes(remoteTrigger).allTextContents(), ["", ""]);
      assert.deepEqual(await menu.getByRole("group", { name: "Local places", exact: true }).getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.querySelector("span").textContent)), ["User folders", "Recent", "Collections"]);
      const noScroll = async (target) => {
        const layout = await target.evaluate((popup) => {
          const { top, bottom, left, right } = popup.getBoundingClientRect();
          const { clientHeight: viewportHeight, clientWidth: viewportWidth } = document.documentElement;
          return { top, bottom, left, right, viewportHeight, viewportWidth, scrollHeight: popup.scrollHeight,
            scrollWidth: popup.scrollWidth, height: popup.clientHeight, width: popup.clientWidth, overflow: getComputedStyle(popup).overflow };
        });
        assert.ok(layout.top >= 0 && layout.bottom <= layout.viewportHeight && layout.left >= 0 && layout.right <= layout.viewportWidth &&
          layout.scrollHeight <= layout.height + 1 && layout.scrollWidth <= layout.width + 1 && layout.overflow === "clip", JSON.stringify(layout));
      };
      await noScroll(root);
      const userFolders = button(menu, "User folders");
      await userFolders.press("ArrowRight");
      const folders = menu.getByRole("group", { name: "User folders", exact: true });
      const homeRow = button(folders, "Home");
      await homeRow.getByText("4 GiB", { exact: true }).waitFor();
      assert.deepEqual(await columns(folders), ["Name", "Free", "Total", "Key"]);
      assert.deepEqual(await sizes(homeRow).allTextContents(), ["4 GiB", "10 GiB"]);
      assert.ok(await width(folders) < rootWidth);
      await noScroll(folders);
      assert.equal(await homeRow.evaluate((row) => row.matches(":focus-visible")), true);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-source-submenu") === "folders");
      await page.keyboard.press("4");
      const remote = menu.locator(".pane-source-submenu");
      await remote.getByRole("button", { name: /^Shared drive 1(?:\s|$)/ }).waitFor();
      assert.deepEqual(await columns(remote), ["Name", "Free", "Total", "Key"]);
      assert.deepEqual(await sizes(button(remote, "Full disk")).allTextContents(), ["0 B", "100 GiB"]);
      assert.deepEqual(await sizes(button(remote, "Older disk")).allTextContents(), ["", ""]);
      await page.waitForFunction((popup) => {
        const { top, bottom } = popup.getBoundingClientRect();
        return top >= 0 && bottom <= document.documentElement.clientHeight;
      }, await remote.elementHandle());
      await noScroll(remote);
      assert.deepEqual(await remote.evaluate((popup) => {
        const header = [...popup.querySelectorAll(".source-columns > span")];
        return [...popup.querySelectorAll(".source-computer-drive")].flatMap((row) => {
          const cells = [...row.querySelectorAll(".source-size")];
          return cells.flatMap((cell, index) => {
            const cellEnd = cell.getBoundingClientRect().right;
            const headingEnd = header[index + 1].getBoundingClientRect().right;
            const valid = Math.abs(cellEnd - headingEnd) < 1 && getComputedStyle(cell).textAlign === "end" &&
              cell.scrollWidth <= cell.clientWidth + 1;
            return valid ? [] : [{ row: row.getAttribute("aria-label"), cellEnd, headingEnd, client: cell.clientWidth, scroll: cell.scrollWidth }];
          });
        });
      }), []);
      await root.evaluate((element) => { element.closest(".location-menu").style.fontSize = "23px"; });
      await page.setViewportSize({ width: 450, height: 485 });
      const next = button(remote, "Next page");
      await next.waitFor();
      assert.equal(await remote.evaluate((element) => getComputedStyle(element).fontSize), "23px");
      await page.waitForFunction((side) => {
        const popup = document.querySelector(`#${side}-pane .pane-source-popup`);
        return popup && popup.getBoundingClientRect().bottom <= document.documentElement.clientHeight;
      }, side);
      const names = new Set();
      for (;;) {
        await noScroll(remote);
        const drives = await remote.getByRole("button", { name: /^Shared drive / }).evaluateAll((buttons) =>
          buttons.map((button) => button.querySelector("span").textContent));
        for (const drive of drives) names.add(drive);
        if (await next.isDisabled()) break;
        await next.click();
      }
      assert.deepEqual([...names], Array.from({ length: 22 }, (_, index) => "Shared drive " + (index + 1)));
      await page.keyboard.press("PageUp");
      assert.ok(await remote.getByRole("button", { name: /^Shared drive / }).count());
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 1400, height: 760 });
    }
    await page.evaluate(() => { window.fixturePickerDriveCount = 22; });
    for (const side of ["left", "right"]) {
      await files(side).press(sourceKey(side));
      await checkSourcePicker(side);
    }
    await page.evaluate(() => { window.fixturePickerDriveCount = 0; });
    {
      await page.evaluate(() => { window.fixturePickerTyped = true; });
      for (const side of ["left", "right"]) {
        await page.emulateMedia({ colorScheme: side === "left" ? "light" : "dark" });
        await files(side).press(sourceKey(side));
        const remote = await openSourceSubmenu(sources(side), "Remote computers");
        const peer = remote.getByRole("group", { name: "Dirlume test PC", exact: true });
        await button(peer, "Vidéos").waitFor();
        assert.deepEqual(await peer.locator(".source-subheading").allTextContents(), ["Remote drives", "User folders"]);
        assert.deepEqual(await peer.locator(".source-computer-drive").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label"))),
          ["Data C:", "Home", "Vidéos", "Documents"]);
        for (const name of ["Vidéos", "Documents"]) {
          assert.equal(await button(peer, name).getAttribute("data-user-folder"), "true");
          assert.deepEqual(await button(peer, name).locator(".source-size").allTextContents(), ["", ""]);
        }
        for (const size of ["", "23px"]) {
          await remote.evaluate((popup, size) => { popup.closest(".location-menu").style.fontSize = size; }, size);
          assert.ok(await remote.evaluate((popup) => {
            const columns = [...popup.querySelectorAll(".source-columns > span")].map((node) => node.getBoundingClientRect());
            const cells = [...popup.querySelectorAll('.source-computer-drive[aria-label="Data C:"] .source-size')];
            return columns[2].left - columns[1].right >= 7 && columns[3].left - columns[2].right >= 7 &&
              cells.every((cell) => cell.clientWidth >= cell.scrollWidth - 1 && getComputedStyle(cell).textAlign === "end");
          }));
        }
        await button(peer, "Home").focus();
        await page.keyboard.press("ArrowDown");
        await waitForFocus(button(peer, "Vidéos"));
        if (side === "right") {
          await page.keyboard.press("Enter");
          await page.waitForFunction(() => window.dirlumeDrive?.[0] === "Vidéos");
          await files(side).getByRole("option", { name: /^nested/ }).waitFor();
          await files(side).press(sourceKey(side));
          await pickSource(sources(side), "Downloads");
          await page.waitForFunction((path) => document.querySelector("#right-path")?.dataset.path === path, downloads);
        } else {
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
          await sources(side).waitFor({ state: "hidden" });
        }
        await page.evaluate(() => document.querySelectorAll(".location-menu").forEach((menu) => menu.style.fontSize = ""));
      }
      await page.evaluate(() => { window.fixturePickerTyped = false; });
      await page.emulateMedia({ colorScheme: null });
    }
    const savedProfiles = await page.evaluate(() => {
      const key = "dirlume.remote-connections";
      const previous = localStorage.getItem(key);
      localStorage.setItem(key, JSON.stringify([...JSON.parse(previous), ...[
        { id: "s1", label: "Build server", credential: "saved-first" },
        { id: "s2", label: "Build server", credential: "saved-second" },
        { id: "alias", label: "Duplicate server", credential: "duplicate-server" },
      ].map((profile) => ({ ...profile, kind: "server" }))]));
      return previous;
    });
    await files("left").press(sourceKey("left"));
    const remoteProfiles = await openSourceSubmenu(sources("left"), "Remote computers");
    const savedServers = remoteProfiles.getByRole("group", { name: "Saved servers", exact: true });
    await savedServers.getByRole("button", { name: "Build server", exact: true }).last().waitFor();
    assert.equal(await savedServers.getByRole("button", { name: "Build server", exact: true }).count(), 2);
    assert.equal(await savedServers.getByRole("button", { name: "Duplicate server", exact: true }).count(), 0);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-source-submenu") === "remote");
    await page.keyboard.press("Escape");
    await sources("left").waitFor({ state: "hidden" });
    await page.evaluate((previous) => localStorage.setItem("dirlume.remote-connections", previous), savedProfiles);
    async function revealSource(side, control) {
      const nextPage = button(sources(side).locator(".pane-source-submenu"), "Next page");
      await Promise.race([control.waitFor(), nextPage.waitFor()]);
      while (!await control.isVisible() && await nextPage.isEnabled()) await nextPage.click();
      await control.waitFor();
      return control;
    }
    async function openPairedDrive(drive) {
      await files("left").press("Alt+F1");
      const remote = await openSourceSubmenu(sources("left"), "Remote computers");
      const lan = remote.getByRole("group", { name: "Dirlume LAN", exact: true });
      const target = lan.getByRole("group", { name: "Dirlume test PC", exact: true }).getByRole("button", { name: new RegExp(`^${drive}`) });
      await (await revealSource("left", target)).click();
      await page.waitForFunction((name) => window.dirlumeDrive?.[0] === name, drive);
    }
    const control = button(pane("left"), "Analyze space");
    const tooltip = page.getByRole("tooltip");
    const detail = "50 GiB free of 200 GiB, 150 GiB used";
    await openPairedDrive("Files");
    await control.getByText("50 GiB free of 200 GiB", { exact: true }).waitFor();
    assert.equal(await control.locator(".space-meter > span").evaluate((meter) => meter.style.width), "75%");
    await button(pane("right"), "Analyze space").getByText("4 GiB free of 10 GiB", { exact: true }).waitFor();
    await control.hover();
    await tooltip.getByText(detail, { exact: true }).waitFor();
    await page.mouse.move(0, 0);
    await tooltip.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 650, height: 680 });
    await control.getByText("50 GiB free of 200 GiB", { exact: true }).waitFor({ state: "hidden" });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const scope = pane("left").locator('summary[aria-label="Analysis scope"]');
    await scope.focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await control.evaluate((node) => node === document.activeElement), true);
    await control.evaluate((node) => node.dispatchEvent(new Event("scroll")));
    await tooltip.getByText(detail, { exact: true }).waitFor();
    await page.setViewportSize({ width: 1400, height: 760 });
    await files("left").getByRole("option", { name: /^nested/ }).dblclick();
    await files("left").getByRole("option", { name: /^note\.txt/ }).waitFor();
    await control.getByText("50 GiB free of 200 GiB", { exact: true }).waitFor();
    await page.evaluate(() => { window.fixtureFree = 40; });
    const refresh = button(pane("left"), "Refresh folder");
    await refresh.click();
    await control.getByText("40 GiB free of 200 GiB", { exact: true }).waitFor();
    await page.evaluate(() => { window.deferCapacity = true; });
    await refresh.click();
    await page.waitForFunction(() => typeof window.finishCapacity === "function");
    await openPairedDrive("Full disk");
    await files("left").getByRole("option", { name: /^nested/ }).click();
    await files("left").press("F5");
    const copyFolder = page.getByRole("dialog", { name: "Copy", exact: true });
    assert.equal(await copyFolder.getByRole("combobox", { name: "Destination", exact: true }).inputValue(), downloads);
    await waitForFocus(button(copyFolder, "Copy"));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.lastTransfer);
    assert.equal(await page.evaluate(() => window.transferCalls), 1);
    assert.deepEqual(await page.evaluate(() => window.lastTransfer.source), {
      kind: "server", connection: 8, segments: ["Full disk", "nested"], folder: true, writable_server: true,
    });
    await copyFolder.waitFor({ state: "hidden" });
    await control.getByText("0 B free of 100 GiB", { exact: true }).waitFor();
    await page.evaluate(() => window.finishCapacity());
    assert.equal(await control.getAttribute("aria-description"), "0 B free of 100 GiB, 100 GiB used");
    await openPairedDrive("Older disk");
    await control.getByText("Analyze space", { exact: true }).waitFor();
    assert.equal(await control.isEnabled(), true);
    {
      await page.evaluate(() => {
        window.fixturePickerError = true;
      });
      await files("right").press("Alt+F2");
      const remote = await openSourceSubmenu(sources("right"), "Remote computers");
      const direct = remote.getByRole("group", { name: "Dirlume LAN", exact: true });
      const notice = direct.getByRole("img", { name: "Could not connect to the file server.", exact: true });
      await notice.waitFor();
      assert.equal(await notice.locator("..").getByText("Dirlume test PC", { exact: true }).count(), 1);
      assert.equal(await direct.getByText("Could not connect to the file server.", { exact: true }).count(), 0);
      assert.equal(await direct.getByText(/Trusted clients/).count(), 0);
      await notice.focus();
      await tooltip.getByText("Could not connect to the file server.", { exact: true }).waitFor();
      assert.equal(await remote.getByRole("group", { name: "KSwitcher LAN", exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.fixturePickerError = false;
      });
    }
    {
      await page.evaluate(() => { window.fixturePickerOffline = true; });
      await files("right").press("Alt+F2");
      const remote = await openSourceSubmenu(sources("right"), "Remote computers");
      const peer = remote.getByRole("group", { name: "Dirlume test PC", exact: true });
      const reconnect = button(peer, "Reconnect to Dirlume test PC");
      await peer.getByRole("img", { name: "Offline", exact: true }).waitFor();
      await reconnect.press("Enter");
      await peer.getByRole("img", { name: "Reconnecting…", exact: true }).waitFor();
      assert.equal(await reconnect.getAttribute("aria-disabled"), "true");
      await reconnect.press("Enter");
      assert.equal(await page.evaluate(() => window.fixtureReconnects), 1);
      await page.evaluate(() => window.finishReconnect(false));
      await peer.getByRole("img", { name: "Check that Dirlume is running on that computer and try again.", exact: true }).waitFor();
      await reconnect.click();
      await peer.getByRole("img", { name: "Reconnecting…", exact: true }).waitFor();
      await page.evaluate(() => window.finishReconnect(true));
      await button(peer, "Files").waitFor();
      assert.equal(await page.evaluate(() => window.fixtureReconnects), 2);
      await button(peer, "Files").press("Enter");
      await files("right").getByRole("option", { name: /^nested/ }).waitFor();
    }
    await page.setViewportSize({ width: 1100, height: 760 });
    await button(page, "Options").click();
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    await button(options, "Computers").click();
    await options.getByRole("heading", { name: "Computers", exact: true }).waitFor();
    await options.getByText("This test PC", { exact: true }).waitFor();
    await options.getByText("Dirlume test PC", { exact: true }).waitFor();
    assert.equal(await options.getByText("Legacy pairing codes", { exact: true }).count(), 0);
    assert.equal(await options.getByText("Old desktop pairing", { exact: true }).count(), 0);
    assert.deepEqual(await page.evaluate(() => window.removedServerCredentials), ["old-pairing-credential"]);
    const group = options.getByRole("group", { name: "Dirlume LAN group", exact: true });
    await group.getByLabel("Group code", { exact: true }).fill("same-fixture-code");
    await button(group, "Join group").click();
    await group.getByLabel("Allow group members to change files and folders", { exact: true }).check();
    await page.waitForFunction(() => window.fixtureGroupWritable === true);
    await button(group, "Copy group code").click();
    await group.getByText("Group code copied. Paste the same code on each computer.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.fixtureLanGroup), "same-fixture-code");
    await button(options, "Done").click();
    await files("left").focus();
    await page.keyboard.down("ControlRight");
    await page.keyboard.press("Digit7");
    await page.keyboard.up("ControlRight");
    await pane("left").getByRole("alert").getByText(/Connect to the Dirlume server at Old desktop pairing/).waitFor();
    await files("left").press("Alt+F1");
    await pickSource(sources("left"), "Recent");
    const recent = page.getByRole("region", { name: "Recent locations in left pane", exact: true });
    await recent.getByRole("option", { name: /^Old desktop folder/ }).dblclick();
    await recent.getByRole("alert").getByText(/This saved connection is missing/).waitFor();
    await button(recent, "Back to files").click();
    await files("left").press("Alt+F1");
    const groupSources = await openSourceSubmenu(sources("left"), "Remote computers");
    const groupPeer = groupSources.getByRole("group", { name: "Group test PC", exact: true });
    await (await revealSource("left", groupPeer.getByRole("button", { name: /^Files/ }))).click();
    await waitForPath("left", "/Files");
    assert.deepEqual(await page.evaluate(() => window.groupTarget), { peer: "group-peer", segments: ["Files"] });
    await files("left").press("F7");
    const lanMkdir = page.getByRole("dialog", { name: "New folder", exact: true });
    await lanMkdir.getByRole("textbox", { name: "Name", exact: true }).fill("Projects");
    await button(lanMkdir, "Create").click();
    await lanMkdir.getByRole("alert").filter({ hasText: "The remote computer allows read access only." }).waitFor();
    await page.evaluate(() => { window.fixturePeerAllowsCreate = true; });
    await button(lanMkdir, "Create").click();
    await lanMkdir.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastLanChange.segments), ["Files", "Projects"]);
    await files("left").press("F7");
    await lanMkdir.getByRole("textbox", { name: "Name", exact: true }).fill("nested/reports/december");
    await button(lanMkdir, "Create").click();
    await lanMkdir.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastLanChange.segments), ["Files", "nested", "reports", "december"]);
    await button(pane("left"), "Tree").click();
    const lanBranch = files("left").getByRole("treeitem", { name: /^nested/ });
    await lanBranch.click();
    await files("left").press("F7");
    await lanMkdir.getByRole("textbox", { name: "Name", exact: true }).fill("Child/2026/december");
    await button(lanMkdir, "Create").click();
    await lanMkdir.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastLanChange.segments), ["Files", "nested", "Child", "2026", "december"]);
    await lanBranch.click();
    await files("left").press("Shift+F4");
    const lanNewFile = page.getByRole("dialog", { name: "New file", exact: true });
    await lanNewFile.getByRole("textbox", { name: "Name", exact: true }).fill("draft.txt");
    await button(lanNewFile, "Create").click();
    const lanEditor = page.getByRole("region", { name: "draft.txt", exact: true });
    const lanContent = lanEditor.locator(".cm-content");
    await lanContent.fill("Updated from the other computer.");
    await lanContent.press(client === "macOS" ? "Meta+s" : "Control+s");
    await page.waitForFunction(() => window.savedLanText);
    assert.deepEqual(await page.evaluate(() => window.savedLanText), {
      id: 10, segments: ["Files", "nested", "draft.txt"], revision: "remote-start", text: "Updated from the other computer.",
    });
    await button(lanEditor, "Close document").click();
    const lanChild = files("left").getByRole("treeitem", { level: 2, name: /note\.txt/ });
    await lanChild.click();
    await (await openMainMenu(page, "Files")).getByRole("menuitem", { name: "Rename", exact: true }).click();
    const lanRename = page.getByRole("dialog", { name: "Rename", exact: true });
    await lanRename.getByRole("textbox", { name: "Name", exact: true }).fill("renamed.txt");
    await button(lanRename, "Rename").click();
    await lanRename.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastLanChange), {
      id: 10, segments: ["Files", "nested", "note.txt"], change: { kind: "rename", name: "renamed.txt" },
    });
    await lanChild.click();
    await files("left").press("Shift+Delete");
    const lanDelete = page.getByRole("dialog", { name: "Delete permanently", exact: true });
    await button(lanDelete, "Delete permanently").click();
    await lanDelete.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastLanChange), {
      id: 10, segments: ["Files", "nested", "note.txt"], change: { kind: "delete", recursive: false },
    });
    await files("left").getByRole("treeitem", { level: 1, name: /^note\.txt/ })
      .and(files("left").locator("[data-current=true]")).waitFor();
    await button(pane("left"), "List").click();
    await waitForPath("left", "/Files");
    await files("left").getByRole("option", { name: /^nested/ }).dblclick();
    await waitForPath("left", "/Files/nested");
    await files("right").press("Alt+F2");
    await pickSource(sources("right"), "Downloads");
    await waitForPath("right", downloads);
    await files("right").getByRole("option", { name: /^note\.txt/ }).click();
    await files("right").press("F5");
    const uploadDialog = page.getByRole("dialog", { name: "Copy", exact: true });
    assert.equal(await uploadDialog.getByRole("textbox", { name: "Destination", exact: true }).inputValue(), "/Files/nested");
    await waitForFocus(button(uploadDialog, "Copy"));
    const beforeUpload = await page.evaluate(() => window.transferCalls);
    await page.keyboard.press("Enter");
    await uploadDialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.transferCalls), beforeUpload + 1);
    assert.equal(await page.evaluate(() => window.lastTransfer.serverDestination), 10);
    await files("left").getByRole("option", { name: /^note\.txt/ }).click();
    await files("left").press("F6");
    const lanMove = page.getByRole("dialog", { name: "Rename or move", exact: true });
    await button(lanMove, "Move").click();
    await lanMove.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => ({
      moving: window.lastTransfer.moving,
      source: window.lastTransfer.source,
    })), {
      moving: true,
      source: { kind: "server", connection: 10, segments: ["Files", "nested", "note.txt"], folder: false, writable_server: true },
    });
    await button(page, "Options").click();
    await button(options, "Computers").click();
    await button(group, "Leave group").click();
    await group.getByLabel("Group code", { exact: true }).waitFor();
    await button(options, "Done").click();
    await page.evaluate(() => { window.fixtureSavedGroup = true; });
    await button(page, "Options").click();
    await button(options, "Computers").click();
    await group.getByText("Waiting for the local network to reconnect to your group…", { exact: true }).waitFor();
    await page.evaluate(() => {
      window.fixtureLanGroup = "same-fixture-code";
      window.fixtureGroupWritable = false;
    });
    await button(group, "Copy group code").waitFor();
    assert.equal(await group.getByLabel("Allow group members to change files and folders").isChecked(), false);
    await button(group, "Leave group").click();
    await group.getByLabel("Group code", { exact: true }).waitFor();
    await button(options, "Done").click();

    async function enter(view, side) {
      await page.goto("http://dirlume.test/");
      await waitForPath(side, initialPath(side));
      await files(side).getByRole("option", { name: /^note\.txt/ }).click();
      if (view === "Local files") return files(side);
      if (view === "Search results") {
        await button(page, "Find files").click();
        const search = page.getByRole("dialog", { name: "Find files", exact: true });
        await button(search, "Search").click();
        await button(search, "Show in panel").click();
        await pane(side).getByRole("heading", { name: view, exact: true }).waitFor();
        return files(side);
      }
      if (view === "Environment variables") {
        const commands = await openCommandTools(page);
        await commands.getByRole("menuitemradio", { name: view, exact: true }).click();
        return page.locator(`.environment-${side}`).getByRole("listbox", { name: view, exact: true });
      }
      if (view === "Git View") {
        await button(page, view).click();
        return page.getByRole("searchbox", { name: "Filter branches", exact: true });
      }
      if (view === "Space Analyzer") {
        await button(pane(side), "Analyze space").click();
        const analyzer = page.locator(`.space-analyzer-${side}`);
        const tree = analyzer.getByRole("treegrid", { name: "Space usage", exact: true });
        await tree.waitFor();
        // The Windows fixture uses an installed clock for the connection-expiry tests.
        if (windows) await page.clock.runFor(32);
        await page.waitForFunction((node) => document.activeElement === node, await tree.elementHandle());
        return button(analyzer, "Treemap");
      }
      if (view === "Quick View") {
        await files(opposite(side)).getByRole("option", { name: /^note\.txt/ }).click();
        await button(page, view).click();
        return page.locator(`.quick-view-${side} .text-view`);
      }
      await page.keyboard.press(sourceKey(side));
      if (view === "Processes") {
        assert.equal(await button(sources(side), "Processes").locator("kbd").textContent(), "0");
        await page.keyboard.press("Digit0");
        await pane(side).getByRole("grid", { name: "Running processes", exact: true }).waitFor();
      } else {
        await button(sources(side), "NetBox").click();
      }
      if (view === "Remote files") await files(side).getByRole("option", { name: /^FTP fixture/ }).dblclick();
      return files(side);
    }

    for (const side of ["left", "right"]) {
      for (const view of ["Local files", "Remote files", "Connections", "Search results", "Processes",
        "Quick View", "Space Analyzer", "Environment variables", "Git View"]) {
        const origin = await enter(view, side);
        await origin.focus();
        const focusedOrigin = await origin.elementHandle();
        for (const target of [side, opposite(side)]) {
          await page.keyboard.press(sourceKey(target));
          await sources(target).waitFor();
          const heading = target === "left" ? "Left pane sources" : "Right pane sources";
          await page.waitForFunction((label) => [...document.querySelectorAll(".pane-source-surface")].some((menu) =>
            menu.getAttribute("aria-label") === label && menu.contains(document.activeElement)), heading).catch(async (error) => {
            const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
            throw new Error(`${client} ${side} ${view} to ${target} sources left focus on ${focused}`, { cause: error });
          });
          await page.keyboard.press("Escape");
          await sources(target).waitFor({ state: "hidden" });
          if (windows) await page.clock.runFor(32);
          await page.waitForFunction((node) => node === document.activeElement, focusedOrigin).catch(async (error) => {
            const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
            throw new Error(`${client} ${side} ${view} after closing ${target} sources left focus on ${focused}`, { cause: error });
          });
        }
        await focusedOrigin.dispose();
        await pressBookmark(0);
        await page.getByText("No folder shortcuts in group 0.", { exact: true }).waitFor();
        await pressBookmark(9);
        await folderPicker.getByRole("option", { name: /^Downloads folder/ }).waitFor();
        await page.keyboard.press("Escape");
        await folderPicker.waitFor({ state: "hidden" });
        await origin.focus();
        await pressBookmark(8);
        await waitForPath(side, bookmark);
        assert.equal(await page.locator(`#${opposite(side)}-path`).getAttribute("data-path"), initialPath(opposite(side)));
      }
      const preview = await enter("Quick View", side);
      await preview.focus();
      await page.keyboard.press(sourceKey(side));
      await pickSource(sources(side), side === "left" ? "Downloads" : "Home");
      await waitForPath(side, initialPath(opposite(side)));
      await page.locator(`.quick-view-${side}`).waitFor({ state: "hidden" });
      assert.equal(await page.locator(`#${opposite(side)}-path`).getAttribute("data-path"), initialPath(opposite(side)));
    }
    // Open a populated group and keep the selection while scaling its shared dialog font.
    await enter("Local files", "left");
    await pressBookmark(9);
    const initialSize = await folderPicker.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
    const picker = folderPicker.getByRole("listbox");
    const selection = await picker.getAttribute("aria-activedescendant");
    await picker.dispatchEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--font-zoom-dialog") !== "");
    assert.equal(await folderPicker.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)), initialSize + 1);
    assert.equal(await picker.getAttribute("aria-activedescendant"), selection);
    assert.ok(await picker.evaluate((node) => document.activeElement === node));
    await picker.press("Escape");
    await folderPicker.waitFor({ state: "hidden" });
    await pressBookmark(9);
    assert.equal(await folderPicker.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)), initialSize + 1);
    await picker.press("Escape");
    await folderPicker.waitFor({ state: "hidden" });
    await pressBookmark(6);
    const before = await folderPicker.boundingBox();
    assert.equal(before.width, 700);
    const beforeList = await picker.boundingBox();
    const resize = await folderPicker.locator('[data-resize-edge="se"]').boundingBox();
    await page.mouse.move(resize.x + resize.width - 5, resize.y + resize.height - 5);
    await page.mouse.down();
    await page.mouse.move(resize.x + resize.width + 75, resize.y + resize.height + 35);
    await page.mouse.up();
    const after = await folderPicker.boundingBox();
    assert.ok(after.width > before.width + 100 && after.height > before.height + 60);
    const afterList = await picker.boundingBox();
    assert.ok(afterList.width > beforeList.width + 100 && afterList.height > beforeList.height + 60);
    await picker.press("Escape");
    await folderPicker.waitFor({ state: "hidden" });
    await pressBookmark(6);
    assert.equal((await folderPicker.boundingBox()).width, after.width);
    assert.equal((await folderPicker.boundingBox()).height, after.height);
    await page.setViewportSize({ width: 560, height: 450 });
    assert.equal((await folderPicker.boundingBox()).width, 524);
    assert.ok(await picker.evaluate((node) => node.scrollHeight > node.clientHeight && node.scrollWidth === node.clientWidth));
    await picker.press("End");
    assert.equal(await picker.getByRole("option", { selected: true }).locator("span").textContent(), "Saved location 18");
    assert.ok(await button(folderPicker, "Remove").isVisible());
    await page.setViewportSize({ width: 1400, height: 760 });
    await picker.press("Escape");
    await folderPicker.waitFor({ state: "hidden" });
    const mainFont = page.locator(".topbar");
    await mainFont.dispatchEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--font-zoom-ui") !== "");
    for (const { saved, expected, version } of [
      { saved: ["1"], expected: "0", version: 9 },
      { saved: "1", expected: "0", version: 9 },
      { saved: ["6"], expected: "6", version: 9 },
      { saved: [], expected: "", version: 9 },
      { saved: ["1"], expected: "1", version: 10 },
    ]) {
      await page.evaluate(({ saved, version }) => {
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ bindingDefaults: version, activeShortcutScheme: "fixture",
          shortcutSchemes: [{ id: "fixture", name: "Fixture", bindings: { processSources: saved, imageFit: ["0"] } }] }));
      }, { saved, version });
      await enter("Local files", "left");
      await page.keyboard.press(sourceKey("left"));
      const processes = button(sources("left"), "Processes").locator("kbd");
      if (expected) {
        assert.equal(await processes.textContent(), expected);
        await page.keyboard.press(`Digit${expected}`);
        await pane("left").getByRole("grid", { name: "Running processes", exact: true }).waitFor();
      } else {
        assert.equal(await processes.count(), 0);
        await page.keyboard.press("Digit0");
        assert.equal(await sources("left").isVisible(), true);
      }
    }
    for (const [profile, provider] of [[/^FTP fixture/, "ftp"], [/^SSH creation fixture/, "ssh"]]) {
      await page.setViewportSize({ width: 1400, height: 760 });
      await files("left").press("Alt+F1");
      await button(sources("left"), "NetBox").click();
      await files("left").getByRole("option", { name: profile }).dblclick();
      await waitForPath("left", "/nested");
      for (const [key, title, name, suffix] of [
        ["F7", "New folder", "Projects", "folder"],
        ["Shift+F4", "New file", "draft.txt", "text_file"],
        ["F7", "New folder", provider === "ssh" ? "/usr/local/lib/orange-fanctl" : "reports/2026/december", "folder"],
      ]) {
        await page.evaluate(() => { window.remoteCreates = []; });
        await files("left").press(key);
        const create = page.getByRole("dialog", { name: title, exact: true });
        await create.getByRole("textbox", { name: "Name", exact: true }).fill(name);
        await button(create, "Create").click();
        if (provider === "ssh") {
          const sudo = page.getByRole("dialog", { name: "SSH permissions", exact: true });
          await sudo.getByLabel("Sudo password", { exact: true }).waitFor();
          await button(sudo, "Continue with sudo").click();
        }
        await create.waitFor({ state: "hidden" });
        const attempts = await page.evaluate(({ provider, suffix }) => window.remoteCreates.filter(({ command }) =>
          command === `create_${provider}_${suffix}`), { provider, suffix });
        if (name.includes("/")) {
          if (provider === "ssh") {
            assert.deepEqual(attempts.map(a => a.elevated), [false, true]);
            for (const attempt of attempts) {
              assert.deepEqual(attempt.segments, ["usr", "local", "lib", "orange-fanctl"]);
              assert.equal(attempt.pathDepth, 4);
            }
          } else {
            assert.deepEqual(attempts.map(a => a.segments.join("/")),
              ["nested/reports", "nested/reports/2026", "nested/reports/2026/december"]);
          }
          continue;
        }
        assert.deepEqual(attempts.map(({ elevated }) => elevated), provider === "ssh" ? [false, true] : [false]);
        assert.deepEqual(attempts.at(-1).segments, ["nested", name]);
        if (suffix === "text_file") {
          await button(page.getByRole("region", { name, exact: true }), "Close document").click();
        }
      }
    }

    await page.goto("http://dirlume.test/");
    await waitForPath("right", downloads);
    await files("left").press("Alt+F1");
    await sources("left").press("Digit6");
    const collectionPane = page.locator("#left-pane");
    const collectionList = files("left");
    await files("right").getByRole("option", { name: /^note\.txt/ }).click();
    await files("right").press("F5");
    const chooseFolder = copy.getByRole("combobox", { name: "Destination", exact: true });
    await waitForFocus(chooseFolder);
    assert.equal(await chooseFolder.inputValue(), "");
    await page.keyboard.press("Escape");
    await copy.waitFor({ state: "hidden" });
    async function nameCollectionItem(title, name) {
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
      await button(dialog, "Create").click();
      await dialog.waitFor({ state: "hidden" });
    }
    await button(collectionPane, "New collection").click();
    await nameCollectionItem("New collection", "Delivery");
    await collectionList.press("F7");
    await nameCollectionItem("New folder", "Notes");
    for (const confirm of [false, true, true]) {
      await files("right").getByRole("option", { name: /^note\.txt/ }).click();
      await files("right").press("F5");
      const dialog = page.getByRole("dialog", { name: "Copy", exact: true });
      const selectedDestination = dialog.getByRole("option", { name: "Collections / Delivery / Notes", exact: true });
      assert.equal(await selectedDestination.evaluate((option) => option.selected), true);
      await waitForFocus(button(dialog, "Copy"));
      if (confirm) {
        await page.keyboard.press("Enter");
      } else {
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Shift+Tab");
        await waitForFocus(chooseFolder);
        await chooseFolder.selectOption({ label: "New collection…" });
        await waitForFocus(chooseFolder);
        await button(dialog, "Cancel").click();
      }
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await collectionList.getByRole("option", { name: /^note\.txt/ }).count(), confirm ? 1 : 0);
    }
    await page.reload();
    await waitForPath("right", downloads);
    await files("right").press("Alt+F2");
    await button(sources("right"), "Collections").click();
    const reopened = files("right");
    await reopened.getByRole("option", { name: "Delivery", exact: true }).click();
    await reopened.press("F5");
    const exportDialog = page.getByRole("dialog", { name: "Copy", exact: true });
    assert.equal(await exportDialog.getByRole("combobox", { name: "Destination", exact: true }).inputValue(), home);
    await button(exportDialog, "Copy").click();
    await exportDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.collectionFolders), { directory: home, paths: [["Delivery"], ["Delivery", "Notes"]] });
    assert.deepEqual(await page.evaluate(() => window.lastTransfer.source), { kind: "local", directory: downloads, name: "note.txt" });
    assert.equal(await page.evaluate(() => window.lastTransfer.destination), [home, "Delivery", "Notes"].join(windows ? "\\" : "/"));
    await reopened.getByRole("option", { name: "Delivery", exact: true }).dblclick();
    await reopened.getByRole("option", { name: "Notes", exact: true }).dblclick();
    const reference = reopened.getByRole("option", { name: /^note\.txt/ });
    await reference.waitFor();
    await waitForPath("right", "Collections/Delivery/Notes");
    await button(pane("right"), "Back").click();
    await waitForPath("right", "Collections/Delivery");
    await button(pane("right"), "Forward").click();
    await waitForPath("right", "Collections/Delivery/Notes");
    await reference.click();
    await reopened.press("Enter");
    await page.waitForFunction(() => window.collectionOpen != null);
    assert.deepEqual(await page.evaluate(() => window.collectionOpen), { directory: downloads, name: "note.txt" });
    await waitForPath("right", "Collections/Delivery/Notes");
    const document = page.locator(".text-window:not([hidden])");
    await reopened.press("F3");
    await document.getByText("Test", { exact: true }).waitFor();
    await button(document, "Close document").click();
    await reopened.press("F4");
    const editor = document.locator(".cm-content");
    await editor.click();
    await editor.press("End");
    await editor.pressSequentially(" edited");
    await editor.press(client === "macOS" ? "Meta+s" : "Control+s");
    await page.waitForFunction(() => window.collectionEdit?.text === "Test edited");
    const saved = await page.evaluate(() => window.collectionEdit);
    assert.equal(saved.directory, downloads);
    assert.equal(saved.name, "note.txt");
    await button(document, "Close document").click();
    await reference.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename", exact: true });
    await rename.getByRole("textbox", { name: "Name", exact: true }).fill("Reference label.txt");
    await button(rename, "Rename").click();
    const aliased = reopened.getByRole("option", { name: /^Reference label\.txt.*note\.txt/ });
    await aliased.waitFor();
    await files("left").press("Alt+F1");
    await button(sources("left"), "Collections").click();
    await waitForPath("left", "Collections");
    await aliased.click();
    await reopened.press("F6");
    const move = page.getByRole("dialog", { name: "Rename or move", exact: true });
    await move.getByRole("combobox", { name: "Destination", exact: true }).selectOption("new");
    await move.getByRole("textbox", { name: "Name", exact: true }).fill("Moved");
    await button(move, "Move").click();
    await aliased.waitFor({ state: "hidden" });
    await files("left").getByRole("option", { name: "Moved", exact: true }).dblclick();
    await waitForPath("left", "Collections/Moved");
    const movingBack = files("left").getByRole("option", { name: /^Reference label\.txt.*note\.txt/ });
    await movingBack.click();
    await files("left").press("F6");
    await button(move, "Move").click();
    await aliased.waitFor();
    await files("left").press("Alt+F1");
    await pickSource(sources("left"), "Home");
    await waitForPath("left", home);
    await aliased.click();
    await reopened.press("Delete");
    const remove = page.getByRole("dialog", { name: "Remove from collection", exact: true });
    await button(remove, "Remove from collection").click();
    await aliased.waitFor({ state: "hidden" });
    assert.equal(await files("left").getByRole("option", { name: /^note\.txt/ }).count(), 1);

    await files("left").press("Alt+F1");
    await button(sources("left"), "NetBox").click();
    await files("left").getByRole("option", { name: /^FTP fixture/ }).dblclick();
    await waitForPath("left", "/nested");
    await files("left").getByRole("option", { name: /^note\.txt/ }).click();
    await files("left").press("F5");
    await button(page.getByRole("dialog", { name: "Copy", exact: true }), "Copy").click();
    await reference.waitFor();
    await files("left").press("Alt+F1");
    await pickSource(sources("left"), "Home");
    await waitForPath("left", home);
    await reference.click();
    await reopened.press("F5");
    await button(exportDialog, "Copy").click();
    await exportDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastTransfer.source), {
      kind: "ftp", connection: 1, segments: ["nested", "note.txt"],
    });
    await openPairedDrive("Files");
    await files("left").getByRole("option", { name: /^nested/ }).click();
    await files("left").press("F5");
    const addCollection = page.getByRole("dialog", { name: "Copy", exact: true });
    await button(addCollection, "Copy").click();
    const directFolder = reopened.getByRole("option", { name: /^nested.*Dirlume test PC/ });
    await directFolder.waitFor();
    await files("left").press("Alt+F1");
    await pickSource(sources("left"), "Home");
    await waitForPath("left", home);
    await directFolder.click();
    await reopened.press("F5");
    await button(exportDialog, "Copy").click();
    await exportDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.lastTransfer.source), {
      kind: "server", connection: 8, segments: ["Files", "nested"], folder: true, writable_server: true,
    });
    const localized = {
      Windows: { language: "en", title: "Folder shortcuts", up: "Move up", down: "Move down" },
      Ubuntu: { language: "uk", title: "Закладки папок", up: "Перемістити вгору", down: "Перемістити вниз" },
      macOS: { language: "ru", title: "Закладки папок", up: "Переместить вверх", down: "Переместить вниз" },
    }[client];
    for (const theme of ["light", "dark"]) {
      await page.evaluate(({ language, theme }) => {
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({
          language, theme, bindingDefaults: 8, activeShortcutScheme: "fixture",
          shortcutSchemes: [{ id: "fixture", name: "Fixture", bindings: { pickerFolderUp: ["Ctrl+Shift+ArrowUp"], pickerFolderDown: [] } }],
        }));
      }, { language: localized.language, theme });
      await page.setViewportSize({ width: theme === "dark" ? 330 : 1100, height: 680 });
      await page.reload();
      await page.locator(`html[lang=${localized.language}][data-theme=${theme}]`).waitFor();
      await waitForPath("left", home);
      await files("left").focus();
      await pressBookmark(9);
      const picker = page.getByRole("dialog", { name: localized.title, exact: true });
      const list = picker.getByRole("listbox");
      await list.waitFor();
      const strip = picker.locator(".dialog-action-strip");
      await picker.evaluate((element) => { element.style.setProperty("--dialog-size", "20px"); });
      assert.ok(await strip.evaluate((element) => {
        const actions = [...element.querySelectorAll("button")];
        const boxes = actions.map((action) => action.getBoundingClientRect());
        return actions.length === 5 && element.scrollWidth === element.clientWidth &&
          boxes.every(({ top, width, height }) => top === boxes[0].top && width === 32 && height === 32) &&
          actions.every((action) => action.getAttribute("aria-label") && action.textContent === "");
      }));
      const up = button(picker, localized.up);
      const down = button(picker, localized.down);
      assert.ok(await up.isDisabled());
      assert.ok(await down.isEnabled());
      await list.press("End");
      assert.ok(await down.isDisabled());
      assert.equal(await down.getAttribute("data-tooltip"), localized.down);
      await list.press("Control+ArrowUp");
      assert.match(await list.getByRole("option", { selected: true }).innerText(), /^Downloads folder/);
      await list.press("Tab");
      const add = strip.getByRole("button").first();
      assert.ok(await add.evaluate((element) => document.activeElement === element && getComputedStyle(element).outlineWidth === "2px"));
      await up.press("Control+Shift+ArrowUp");
      assert.match(await list.getByRole("option").first().innerText(), /^Downloads folder/);
      assert.equal(await up.isDisabled(), true);
      assert.match(await up.getAttribute("data-tooltip"), /↑/);
    }
    const sampleNames = ["a.md", "longer-filename.md", ".editorconfig", "LICENSE"];
    for (const alignFiles of [true, false]) {
      await page.evaluate(({ alignFiles, home, sampleNames }) => {
        sessionStorage.setItem("collection-extension-fixture", "true");
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ language: "en", theme: "light",
          selectedPanelModes: { left: "full", right: "full" },
          panelModes: { full: { name: "", list: [{ field: "name", width: "0" }], status: [{ field: "name", width: "0" }],
            alignFiles, columnSizingVersion: 1 } },
        }));
        localStorage.setItem("dirlume.collections.v1", JSON.stringify([{ kind: "folder", id: "align", name: "Alignment samples",
          children: sampleNames.map((name, index) => ({ kind: "reference", id: "align-" + index, name, directory: false,
            origin: { kind: "local", path: index === 1 ? home : home + "/" + "long source path/".repeat(8) + "originals" } })),
        }]));
      }, { alignFiles, home, sampleNames });
      await page.setViewportSize({ width: 1440, height: 760 });
      await page.reload();
      await waitForPath("left", home);
      await files("right").press(sourceKey("right"));
      await pickSource(sources("right"), "Collections");
      await files("right").getByRole("option", { name: "Alignment samples", exact: true }).dblclick();
      const names = (side) => files(side).locator(".file-row").filter({ has: page.locator(".file-name-text") });
      await names("right").filter({ hasText: "longer-filename" }).waitFor();
      for (const width of [1440, 820]) {
        await page.setViewportSize({ width, height: 660 });
        for (const name of sampleNames) {
          const rightRow = files("right").locator(".file-row").filter({ has: page.locator(".collection-filename") })
            .filter({ has: page.locator(".collection-base-name").and(page.getByText(alignFiles ? name.replace(/\.md$/, "") : name, { exact: true })) });
          const rightName = rightRow.locator(".file-name");
          await rightName.waitFor();
          const hasExtension = name.endsWith(".md");
          if (alignFiles && hasExtension) {
            const position = (locator) => locator.evaluate((cell) => {
              const extension = cell.querySelector(".file-name-aligned > span:last-child");
              return { text: extension.textContent, offset: extension.getBoundingClientRect().left - cell.getBoundingClientRect().left };
            });
            const sameFile = files("left").locator(".file-row").filter({ has: page.locator(".file-name-aligned > span:first-child")
              .and(page.getByText(name.slice(0, -3), { exact: true })) }).locator(".file-name");
            const [left, right] = await Promise.all([position(sameFile), position(rightName)]);
            assert.equal(right.text, "md");
            assert.ok(Math.abs(left.offset - right.offset) <= 2, JSON.stringify({ left, right, name, width }));
          } else {
            assert.equal(await rightName.locator(".collection-base-name").textContent(), name);
            assert.equal(await rightName.locator(".file-name-aligned").count(), 0);
          }
          assert.equal(await rightName.locator(".collection-base-name + .link-icon + .collection-origin").count(), 1);
        }
        const longOrigin = files("right").locator(".collection-filename").filter({ hasText: "long source path" });
        assert.ok(await longOrigin.first().locator(".collection-origin").evaluate((node) => node.scrollWidth > node.clientWidth));
      }
    }
    await page.evaluate(() => sessionStorage.setItem("extra-user-folder", "yes"));
    await page.setViewportSize({ width: 1400, height: 760 });
    await page.reload();
    await waitForPath("left", home);
    async function setUserFolderVisibility(visible) {
      await button(page, "Options").click();
      await button(options, "Main File Panels").click();
      await options.getByRole("checkbox", { name: "Show User folders", exact: true }).setChecked(visible);
      await button(options, "Done").click();
    }
    async function checkHiddenUserFolders() {
      for (const side of ["left", "right"]) {
        await files(side).press(sourceKey(side));
        assert.equal(await button(sources(side), "User folders").count(), 0);
        await button(sources(side), "Recent").waitFor();
        await page.keyboard.press("Escape");
      }
    }
    await setUserFolderVisibility(false);
    await checkHiddenUserFolders();
    await page.reload();
    await waitForPath("left", home);
    await checkHiddenUserFolders();
    await setUserFolderVisibility(true);
    for (const side of ["left", "right"]) {
      await files(side).press(sourceKey(side));
      const folders = await openSourceSubmenu(sources(side), "User folders");
      await button(folders, "Vidéos").click();
      await waitForPath(side, bookmark);
    }
    for (const [theme, drives] of [
      ["light", [windows ? { label: "C:", path: "C:\\" } : { label: "File system", path: "/" }]],
      ["dark", windows ? [{ label: "C:", path: "C:\\" }, { label: "D:", path: "D:\\" }] : [{ label: "File system", path: "/" }]],
    ]) {
      const expectedGroups = ["Local drives", "Other pane location", "Local places", "Connections", "Tools"];
      await page.evaluate(({ theme, drives }) => {
        const key = "dirlume.preferences.v1";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme, showUserFolders: true }));
        sessionStorage.setItem("source-drive-fixture", JSON.stringify(drives));
      }, { theme, drives });
      await page.reload();
      await waitForPath("left", home);
      await page.locator(`html[data-theme=${theme}]`).waitFor();
      for (const side of ["left", "right"]) {
        await files(side).press(sourceKey(side));
        const root = sources(side).locator(".pane-source-popup:not(.pane-source-submenu)");
        assert.deepEqual(await root.locator(".location-source-group").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
          expectedGroups);
        const drive = button(root, drives[0].label);
        assert.ok(await drive.evaluate((item) => item === document.activeElement));
        if (windows) assert.equal(await drive.locator("kbd").textContent(), "C");
        for (const next of [...drives.slice(1).map(({ label }) => label), "Other pane location", "User folders"]) {
          await page.keyboard.press("ArrowDown");
          assert.ok(await button(root, next).evaluate((item) => item === document.activeElement));
        }
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({ width: 820, height: 420 });
      for (const side of ["left", "right"]) {
        await files(side).press(sourceKey(side));
        const root = sources(side).locator(".pane-source-popup:not(.pane-source-submenu)");
        const first = button(root, drives[0].label);
        await first.waitFor();
        assert.ok(await first.evaluate((item) => item === document.activeElement));
        const nextPage = button(root, "Next page");
        await nextPage.waitFor();
        const groups = new Set();
        for (let index = 0; index < 16; index++) {
          const bounds = await root.boundingBox();
          assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 420);
          for (const label of await root.locator(".location-source-group").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")))) groups.add(label);
          if (!await nextPage.isEnabled()) break;
          await page.keyboard.press("PageDown");
        }
        assert.equal(await nextPage.isEnabled(), false);
        assert.deepEqual([...groups], expectedGroups);
        await page.keyboard.press("4");
        const remote = sources(side).locator(".pane-source-submenu");
        await remote.waitFor();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("data-source-submenu") === "remote");
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({ width: 1400, height: 760 });
    }
    if (windows) {
      await page.evaluate(() => {
        sessionStorage.removeItem("collection-extension-fixture");
        sessionStorage.removeItem("extra-user-folder");
        sessionStorage.setItem("archive-drive-fixture", "yes");
        sessionStorage.setItem("source-drive-fixture", JSON.stringify([{ label: "C:", path: "C:\\" }, { label: "D:", path: "D:\\" }]));
        const key = "dirlume.preferences.v1";
        const preferences = JSON.parse(localStorage.getItem(key));
        const scheme = { id: "archive-drive", name: "Archive drive", bindings: { driveCSources: ["X"] } };
        localStorage.setItem(key, JSON.stringify({ ...preferences, activeShortcutScheme: scheme.id,
          shortcutSchemes: [scheme], profileBindings: undefined }));
      });
      await page.reload();
      await waitForPath("left", home);
      await waitForPath("right", downloads);
      const root = downloads + "\\drive-selection.zip!/";
      await files("right").locator('[role="option"][data-tooltip="drive-selection.zip"]').dblclick();
      await waitForPath("right", root);
      await files("left").press(sourceKey("left"));
      await button(sources("left"), "C:").click();
      await waitForPath("left", root);
      assert.equal(await page.locator("#right-path").getAttribute("data-path"), root);
      await files("left").getByRole("option", { name: /^nested/ }).dblclick();
      await waitForPath("left", root + "nested");
      await files("right").press(sourceKey("right"));
      assert.equal(await button(sources("right"), "C:").locator("kbd").textContent(), "X");
      await page.keyboard.press("x");
      await waitForPath("right", root + "nested");
      assert.equal(await page.locator("#left-path").getAttribute("data-path"), root + "nested");
      await files("right").press(sourceKey("right"));
      await button(sources("right"), "D:").click();
      await waitForPath("right", "D:\\");
      assert.equal(await page.locator("#left-path").getAttribute("data-path"), root + "nested");
      await files("left").press(sourceKey("left"));
      await pickSource(sources("left"), "Home");
      await waitForPath("left", home);
      await files("right").press(sourceKey("right"));
      await button(sources("right"), "C:").click();
      await waitForPath("right", home);
      console.log("Verified the same-drive archive root and nested folder, remapped drive key, and regular drive destinations.");
    } else if (client === "Ubuntu") {
      const other = await page.locator("#right-path").getAttribute("data-path");
      await files("left").press(sourceKey("left"));
      await button(sources("left"), "File system").click();
      await waitForPath("left", "/");
      assert.equal(await page.locator("#right-path").getAttribute("data-path"), other);
    }
    console.log(`Verified workspace sources and numbered bookmarks with ${client} bindings.`);
    console.log(`Verified one-row bookmark controls, localized labels, focus and remapped shortcuts with ${client} settings.`);
    await page.close();
  }
} finally {
  await browser.close();
}
