import assert from "node:assert/strict";
import { browseArchiveEntry } from "./archive-smoke.mjs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { openSourceSubmenu, pickSource, selectSourceRow, sourcePicker } from "./pane-source-smoke-helpers.mjs";

const store = "dirlume.recent-locations.v1";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const filePane = (page, side) => page.getByRole("region", { name: side + " pane", exact: true });
const recentPane = (page, side) => page.getByRole("region", { name: "Recent locations in " + side + " pane", exact: true });
const fileRow = (page, side, name) => page.locator('#' + side + '-files [data-tooltip=' + JSON.stringify(name) + ']');
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), store);
const calls = (page) => page.evaluate(() => window.recentFixture.calls);
async function openAddressRecent(page, side, keyboard = false) {
  const input = await editPaneAddress(page, side);
  const scope = filePane(page, side);
  if (keyboard) await input.press("Alt+ArrowDown");
  else await button(scope, "Show recent folders").click();
  const menu = scope.getByRole("listbox", { name: "Recent folders", exact: true });
  await menu.waitFor();
  return { input, menu };
}
async function saveShortcut(page, side, group) {
  const list = page.locator("#" + side + "-files");
  await list.dispatchEvent("keydown", { key: String(group), code: "Digit" + group, ctrlKey: true, shiftKey: true,
    bubbles: true, cancelable: true });
  const editor = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
  await button(editor, "Save").click();
  await editor.waitFor({ state: "hidden" });
}
const waitPath = (page, side, path) => page.waitForFunction(({ side, path }) =>
  document.getElementById(side + "-path")?.dataset.path === path &&
  document.getElementById(side + "-files")?.getAttribute("aria-busy") === "false", { side, path });

async function openSource(page, side, source, scope = filePane(page, side)) {
  await button(scope, "Locations for " + side + " pane").click();
  const menu = page.getByRole("group", { name: (side === "left" ? "Left" : "Right") + " pane sources", exact: true });
  if (source === "Recent") {
    const labels = await menu.getByRole("button").allTextContents();
    const folders = labels.findIndex((label) => label.trim() === "User folders");
    assert.ok(folders >= 0);
    assert.equal(labels[folders + 1]?.trim(), "Recent");
  }
  await pickSource(menu, source);
}

async function chooseRecent(page, side, filter, viaMouse = false) {
  const pane = recentPane(page, side);
  const search = pane.getByRole("searchbox", { name: "Filter recent locations", exact: true });
  await search.fill(filter);
  const row = pane.getByRole("option");
  await row.waitFor();
  if (viaMouse) await row.dblclick();
  else await search.press("Enter");
}

async function verifyParentReturn(page, side, entry, destination, parent, browseArchive = false) {
  const list = page.locator("#" + side + "-files");
  const row = fileRow(page, side, entry);
  if (browseArchive) await browseArchiveEntry(row);
  else {
    await row.click();
    await page.keyboard.press("Enter");
  }
  await waitPath(page, side, destination);
  const parentRow = fileRow(page, side, "..");
  assert.equal(await parentRow.getAttribute("data-current"), "true");
  assert.equal(await list.getAttribute("aria-activedescendant"), await parentRow.getAttribute("id"));
  assert.ok(await list.evaluate((node) => node === document.activeElement));
  await page.keyboard.press("Enter");
  await waitPath(page, side, parent);
}

async function checkRetiredLocations(page, local, downloads) {
  const path = "D:\\old-share";
  const label = "Old paired computer";
  const peer = "retired-peer";
  const retirement = "KSwitcher LAN file access was retired. Pair this computer through Dirlume LAN.";
  const keys = {
    recent: store, connections: "dirlume.remote-connections", shortcuts: "dirlume.folder-shortcuts.v1",
    collections: "dirlume.collections.v1", workspace: "dirlume.workspace.v1",
  };
  const profile = { kind: "kswitcher", id: "old-bridge", label, peer };
  const recent = { kind: "kswitcher", path, peer, name: "old-share", source: label };
  const shortcut = { title: "Old bookmark", path, peer: { id: peer, name: label, online: true } };
  const reference = { kind: "reference", id: "old-reference", name: "Old reference", directory: true,
    origin: { kind: "kswitcher", peer, path, address: label } };
  const collection = { kind: "folder", id: "old-collection", name: "Old collection", children: [reference] };
  await page.setViewportSize({ width: 1180, height: 740 });
  await page.evaluate(({ keys, profile, recent, shortcut, collection, local }) => {
    const old = { kind: "kswitcher", path: recent.path, peer: recent.peer };
    const workspace = {
      panels: {
        left: { place: old, position: 1, history: [{ kind: "local", path: local, parent: null }, old] },
        right: { place: old, position: 0, history: [old] },
      },
      active: "left", split: 50, documents: [], activeDocument: null,
    };
    sessionStorage.setItem("retired-location-fixture", JSON.stringify({
      [keys.connections]: [profile], [keys.recent]: [recent], [keys.shortcuts]: [[shortcut]],
      [keys.collections]: [collection], [keys.workspace]: workspace,
    }));
  }, { keys, profile, recent, shortcut, collection, local });
  await page.reload();
  await waitPath(page, "left", local);
  await waitPath(page, "right", downloads);
  const read = (key) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), keys[key]);
  assert.deepEqual(await read("connections"), [profile]);
  assert.deepEqual(await read("recent"), [recent]);
  assert.deepEqual((await read("shortcuts"))[0], [shortcut]);
  assert.deepEqual(await read("collections"), [collection]);

  const options = page.getByRole("dialog", { name: "Options", exact: true });
  await button(page, "Options").click();
  await button(options, "Computers").click();
  const retired = options.getByRole("group", { name: "KSwitcher LAN (retired)", exact: true });
  await retired.getByText(label, { exact: true }).waitFor();
  await retired.getByText(retirement, { exact: true }).waitFor();
  await button(retired, "Remove " + label).click();
  const removeConnection = page.getByRole("dialog", { name: "Remove connection", exact: true });
  await button(removeConnection, "Remove connection").click();
  await retired.waitFor({ state: "hidden" });
  assert.deepEqual(await read("connections"), []);
  await options.press("Escape");
  await options.waitFor({ state: "hidden" });

  await page.locator("#left-files").focus();
  await page.keyboard.down("ControlRight");
  await page.keyboard.press("Digit0");
  await page.keyboard.up("ControlRight");
  await page.getByText(retirement, { exact: true }).waitFor();
  const commands = await openMainMenu(page, "Commands");
  await commands.getByRole("menuitem", { name: /^Folder shortcuts/ }).click();
  const bookmarks = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
  await bookmarks.getByRole("button", { name: /^Group 0/ }).click();
  const oldBookmark = bookmarks.getByRole("option").filter({ hasText: "Old bookmark" });
  await oldBookmark.getByText(label + " · " + path, { exact: true }).waitFor();
  await oldBookmark.getByText("KSwitcher LAN (retired)", { exact: true }).waitFor();
  await oldBookmark.dblclick();
  await bookmarks.getByRole("alert").getByText(retirement).waitFor();
  await button(bookmarks, "Remove").click();
  await oldBookmark.waitFor({ state: "hidden" });
  assert.deepEqual((await read("shortcuts"))[0], []);
  if (await bookmarks.isVisible()) await bookmarks.press("Escape");

  const recentView = recentPane(page, "left");
  await openSource(page, "left", "Recent");
  await chooseRecent(page, "left", "old-share", true);
  await recentView.getByRole("alert").getByText(retirement).waitFor();
  await button(recentView, "Remove from Recent").click();
  assert.deepEqual(await read("recent"), []);
  await button(recentView, "Back to files").click();

  await openSource(page, "left", "Collections");
  const list = page.locator("#left-files");
  await list.getByRole("option", { name: "Old collection", exact: true }).dblclick();
  const oldReference = list.getByRole("option", { name: /Old reference.*old-share.*retired/ });
  await oldReference.dblclick();
  await page.getByText(/^Could not open .*KSwitcher LAN file access was retired/).waitFor();
  await oldReference.click();
  await list.press("F8");
  const remove = page.getByRole("dialog", { name: "Remove from collection", exact: true });
  await button(remove, "Remove from collection").click();
  await oldReference.waitFor({ state: "hidden" });
  assert.deepEqual((await read("collections"))[0].children, []);
  assert.deepEqual(await page.evaluate(() => window.recentFixture.retiredCalls), []);
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const platform of ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64", "Macintosh; Intel Mac OS X 10_15_7"]) {
    const windows = platform.startsWith("Windows");
    const home = windows ? "C:\\fixture" : "/fixture";
    const sep = windows ? "\\" : "/";
    const local = home + sep + "Local folder";
    const downloads = home + sep + "Downloads folder";
    const smb = "\\\\RemoteShare\\Files\\nested";
    const page = await browser.newPage({ userAgent: "Mozilla/5.0 (" + platform + ")", viewport: { width: 1180, height: 700 }, locale: "en-US" });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(({ home, local, downloads, sep, smb }) => {
      const retiredFixture = sessionStorage.getItem("retired-location-fixture");
      if (retiredFixture !== null) {
        sessionStorage.removeItem("retired-location-fixture");
        for (const [key, value] of Object.entries(JSON.parse(retiredFixture))) {
          localStorage.setItem(key, JSON.stringify(value));
        }
      }
      const state = window.recentFixture = { calls: [], retiredCalls: [], offline: false, verifySsh: false, smbCredentials: false };
      if (!localStorage.getItem("dirlume.remote-connections")) {
        localStorage.setItem("dirlume.remote-connections", JSON.stringify([
          { kind: "server", id: "server-profile", label: "Saved Server", credential: "SECRET-invitation" },
        ]));
      }
      localStorage.setItem("dirlume.smb-locations", JSON.stringify([
        { kind: "smb", id: "smb-profile", label: "Saved SMB", path: smb },
      ]));
      if (!localStorage.getItem("dirlume.collections.v1")) {
        localStorage.setItem("dirlume.collections.v1", JSON.stringify([
          { kind: "folder", id: "fixture-collection", name: "Fixture collection", children: [
            { kind: "folder", id: "fixture-nested", name: "Nested collection", children: [] },
          ] },
        ]));
      }
      const folder = (name) => ({ name, directory: true, hidden: false, link: false, size: null, modified: null });
      const listing = (entries = []) => ({ entries, omitted: 0, elevated: false });
      const nested = (segments) => segments.length ? listing() : listing([folder("nested")]);
      const localListing = (path) => ({
        path, parent: path === home ? null : path.slice(0, path.lastIndexOf(sep)),
        ...listing(path === home ? [folder("Local folder"), folder("Downloads folder"),
          { ...folder("fixture.zip"), directory: false, size: 1 }] :
          state.walkSmb && path === smb ? [folder("nested")] : []),
      });
      const network = (kind, id, address, segments = []) => ({
        id, address, origin: kind + "://fixture", segments, listing: nested(segments),
      });
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args = {}) => {
          if (command.includes("kswitcher")) state.retiredCalls.push(command);
          switch (command) {
            case "locations":
            case "user_folders": return [{ label: "Home", userFolder: true, path: home }, { label: "Downloads", userFolder: true, path: downloads }];
            case "list_directory":
              if (args.path === state.unavailablePath) throw "The fixture folder is unavailable.";
              return localListing(args.path);
            case "open_archive": return { id: 4001, path: args.path, parent: home, writable: true, canAdd: true, listing: nested([]) };
            case "list_archive":
              state.calls.push([command, args.segments]);
              return nested(args.segments);
            case "connect_lan_group_peer":
              state.calls.push([command, args.peer, args.segments]);
              return { ...network("https", 7001, "LAN host", args.segments), share: "lan-share",
                listing: state.walkSmb ? nested(args.segments.slice(1)) : nested(args.segments) };
            case "list_lan_paired_peers":
              return state.walkSmb ? [{ id: "paired:test", name: "LAN host", online: true }] : [];
            case "list_lan_group_drives":
              return [{ name: "Shared drive", kind: "fixed", available: 256, total: 512 }];
            case "file_icons": return args.items.map(() => null);
            case "ftp_profiles": return [{ id: "ftp-profile", label: "Saved FTP", host: "ftp.example", port: 21, hasSecret: true }];
            case "ssh_profiles": return [
              { id: "ssh-profile", label: "Saved SFTP", host: "ssh.example", port: 22, hasSecret: true },
              { id: "ssh-other", label: "Second SFTP connection", host: "ssh.example", port: 22, hasSecret: true },
            ];
            case "connect_ftp":
              state.calls.push([command, args.id, args.segments ?? []]);
              if (state.offline) throw "Connect to the FTP host and try again.";
              return network("ftp", 1234, "Transfer fixture host", args.segments);
            case "connect_ssh":
              state.calls.push([command, args.id, args.segments ?? [], args.approvals?.length ?? 0]);
              if (state.verifySsh && !args.approvals?.length) {
                return { kind: "verifyHost", verification: { host: "ssh.example", port: 22, fingerprint: "SHA256:fixture" } };
              }
              return { kind: "connected", ...network("ssh", 5678, "Secure fixture host", args.segments) };
            case "connect_saved_server":
              state.calls.push([command, args.segments ?? []]);
              assertCredential(args.credential);
              return { ...network("https", 9012, "Server fixture host", args.segments), share: "share-id" };
            case "list_ftp":
            case "list_ssh": return nested(args.segments);
            case "list_server": return nested(state.walkSmb && args.id === 7001 ? args.segments.slice(1) : args.segments);
            case "connect_smb":
              state.calls.push([command, args.path, !!args.credentials]);
              return state.smbCredentials && !args.credentials ? { kind: "credentials_required" } :
                { kind: "opened", listing: { ...localListing(args.path), parent: "\\\\RemoteShare\\Files" }, warning: null };
            default: return null;
          }
        },
      };
      function assertCredential(credential) {
        if (credential !== "SECRET-invitation") throw Error("Expected the saved invitation to be loaded only at reconnect");
      }
    }, { home, local, downloads, sep, smb });

    await page.goto("http://dirlume.test/");
    await waitPath(page, "left", home);
    await waitPath(page, "right", downloads);
    await openSource(page, "left", "Recent");
    const leftRecent = recentPane(page, "left");
    const rightRecent = recentPane(page, "right");
    await leftRecent.getByText("No recent locations yet.", { exact: true }).waitFor();
    assert.deepEqual(await stored(page), []);
    await button(leftRecent, "Back to files").click();

    await fileRow(page, "left", "Local folder").dblclick();
    await waitPath(page, "left", local);
    await saveShortcut(page, "left", 1);
    const providers = [["NetBox", "Saved FTP"], ["NetBox", "Saved SFTP"], ["Remote computers", "Saved Server"]];
    for (const [index, [name, profile]] of providers.entries()) {
      if (name === "Remote computers") {
        await button(filePane(page, "left"), "Locations for left pane").click();
        await selectSourceRow(await openSourceSubmenu(sourcePicker(page, "left"), name), profile);
      } else {
        await openSource(page, "left", name);
        await fileRow(page, "left", profile).dblclick();
      }
      await fileRow(page, "left", "nested").dblclick();
      await waitPath(page, "left", "/nested");
      await saveShortcut(page, "left", index + 2);
    }
    if (windows) {
      await openSource(page, "left", "SMB");
      await fileRow(page, "left", "Saved SMB").dblclick();
      await waitPath(page, "left", smb);
      await saveShortcut(page, "left", 5);
    }
    await openSource(page, "left", "Home");
    await waitPath(page, "left", home);
    await browseArchiveEntry(fileRow(page, "left", "fixture.zip"));
    await fileRow(page, "left", "nested").dblclick();
    const archivePath = home + sep + "fixture.zip!/nested";
    await waitPath(page, "left", archivePath);
    await saveShortcut(page, "left", 7);
    await openSource(page, "left", "Collections");
    const collection = page.locator("#left-files");
    await collection.getByRole("option", { name: "Fixture collection", exact: true }).dblclick();
    await collection.getByRole("option", { name: "Nested collection", exact: true }).dblclick();
    await collection.dispatchEvent("keydown", { key: "8", code: "Digit8", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    const collectionShortcut = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
    await button(collectionShortcut, "Save").click();
    await collectionShortcut.waitFor({ state: "hidden" });
    await button(filePane(page, "left"), "Parent folder").click();
    await waitPath(page, "left", "Collections/Fixture collection");
    await openSource(page, "left", "Home");
    await waitPath(page, "left", home);
    let snapshot = await stored(page);
    assert.equal(snapshot[0].path, home);
    assert.equal(snapshot.filter(({ segments }) => segments?.join("/") === "nested").length, 3);
    assert.equal(snapshot.some(({ kind }) => kind === "smb"), windows);
    assert.doesNotMatch(JSON.stringify(snapshot), /SECRET|credential|\b(1234|5678|9012)\b/);

    await page.reload();
    await waitPath(page, "left", home);
    await waitPath(page, "right", downloads);
    const addressRecents = await openAddressRecent(page, "right");
    assert.deepEqual(await addressRecents.menu.getByRole("option").allTextContents(),
      snapshot.filter(({ kind }) => kind === "local").map(({ path }) => path));
    await page.evaluate((path) => { window.recentFixture.unavailablePath = path; }, local);
    await addressRecents.menu.getByRole("option", { name: local, exact: true }).click();
    await filePane(page, "right").getByRole("alert").filter({ hasText: "The fixture folder is unavailable." }).waitFor();
    await waitPath(page, "right", downloads);
    await page.evaluate(() => { window.recentFixture.unavailablePath = undefined; });
    const retryRecents = await openAddressRecent(page, "right");
    await retryRecents.menu.getByRole("option", { name: local, exact: true }).click();
    await waitPath(page, "right", local);
    await waitPath(page, "left", home);
    for (const [digit, path] of [[1, local], [2, "/nested"], [3, "/nested"], [4, "/nested"],
      ...(windows ? [[5, smb]] : []), [7, archivePath]]) {
      await page.locator("#right-files").focus();
      await page.keyboard.down("ControlRight");
      await page.keyboard.press(`Digit${digit}`);
      await page.keyboard.up("ControlRight");
      await waitPath(page, "right", path);
    }
    assert.ok((await calls(page)).some(([command, segments]) => command === "list_archive" && segments.join("/") === "nested"));
    await page.locator("#right-files").focus();
    await page.keyboard.down("ControlRight");
    await page.keyboard.press("Digit8");
    await page.keyboard.up("ControlRight");
    await waitPath(page, "right", "Collections/Fixture collection/Nested collection");
    const shortcuts = await page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.folder-shortcuts.v1")));
    assert.doesNotMatch(JSON.stringify(shortcuts), /SECRET|credential|\b(1234|5678|9012|4001)\b/);
    await openSource(page, "right", "Downloads");
    await waitPath(page, "right", downloads);
    await button(filePane(page, "right"), "Refresh folder").click();
    await waitPath(page, "right", downloads);
    snapshot = await stored(page);
    const before = await calls(page);
    await openSource(page, "right", "Recent");
    await rightRecent.getByRole("searchbox").waitFor();
    assert.deepEqual(await calls(page), before);
    assert.deepEqual(await stored(page), snapshot);
    await rightRecent.getByRole("searchbox").fill("no such folder");
    await rightRecent.getByText("No recent locations match the filter.", { exact: true }).waitFor();

    await page.evaluate(() => { window.recentFixture.offline = true; });
    await chooseRecent(page, "right", "/nested transfer");
    await rightRecent.getByRole("alert").filter({ hasText: "Connect to the FTP host" }).waitFor();
    assert.deepEqual(await stored(page), snapshot);
    await page.evaluate(() => { window.recentFixture.offline = false; });
    await chooseRecent(page, "right", "/nested transfer", true);
    await waitPath(page, "right", "/nested");
    await waitPath(page, "left", home);
    assert.deepEqual((await calls(page)).at(-1), ["connect_ftp", "ftp-profile", ["nested"]]);
    assert.equal((await stored(page))[0].kind, "ftp");

    await openSource(page, "right", "Recent");
    await page.evaluate(() => { window.recentFixture.verifySsh = true; });
    await chooseRecent(page, "right", "/nested secure");
    const trust = page.getByRole("dialog", { name: "Verify SSH server", exact: true });
    await button(trust, "Cancel").click();
    await rightRecent.getByRole("searchbox").waitFor();
    assert.equal((await stored(page))[0].kind, "ftp");
    await chooseRecent(page, "right", "/nested secure");
    await button(trust, "Trust and connect").click();
    await rightRecent.waitFor({ state: "hidden" });
    assert.deepEqual((await calls(page)).at(-1), ["connect_ssh", "ssh-profile", ["nested"], 1]);
    await page.evaluate(() => { window.recentFixture.verifySsh = false; });
    await openSource(page, "left", "NetBox");
    await fileRow(page, "left", "Second SFTP connection").dblclick();
    await waitPath(page, "left", "/");
    const secondAddress = await editPaneAddress(page, "left");
    await secondAddress.fill("/second-only");
    await secondAddress.press("Enter");
    await waitPath(page, "left", "/second-only");
    const secondRecents = await openAddressRecent(page, "left", true);
    assert.deepEqual(await secondRecents.menu.getByRole("option").allTextContents(), ["/second-only", "/"]);
    await secondRecents.input.press("Escape");
    await secondRecents.input.press("Escape");
    const sshRecents = await openAddressRecent(page, "right", true);
    assert.deepEqual(await sshRecents.menu.getByRole("option").allTextContents(), ["/nested", "/"]);
    await sshRecents.input.press("ArrowDown");
    await sshRecents.input.press("ArrowDown");
    await sshRecents.input.press("Enter");
    await waitPath(page, "right", "/");
    await waitPath(page, "left", "/second-only");
    await openSource(page, "left", "Home");
    await waitPath(page, "left", home);

    await openSource(page, "right", "Recent");
    await chooseRecent(page, "right", "/nested Dirlume server");
    await rightRecent.waitFor({ state: "hidden" });
    assert.deepEqual((await calls(page)).at(-1), ["connect_saved_server", ["nested"]]);

    if (windows) {
      await openSource(page, "right", "Recent");
      await page.evaluate(() => { window.recentFixture.smbCredentials = true; });
      await chooseRecent(page, "right", smb);
      const connect = page.getByRole("dialog", { name: "Connect to SMB", exact: true });
      await connect.getByLabel("Username", { exact: true }).fill("user");
      await connect.getByLabel("Password", { exact: true }).fill("SECRET-password");
      await button(connect, "Connect").click();
      await waitPath(page, "right", smb);
      assert.deepEqual((await calls(page)).at(-1), ["connect_smb", smb, true]);
    }

    await openSource(page, "right", "Recent");
    await chooseRecent(page, "right", local);
    await waitPath(page, "right", local);
    await waitPath(page, "left", home);
    await openSource(page, "left", "Recent");
    const leftFilter = leftRecent.getByRole("searchbox");
    await leftFilter.fill(local);
    await leftFilter.press("ArrowDown");
    await page.keyboard.press("Tab");
    assert.equal(await button(leftRecent, "Open folder").evaluate((node) => document.activeElement === node), true);
    await page.keyboard.press("Tab");
    assert.equal(await button(leftRecent, "Remove from Recent").evaluate((node) => document.activeElement === node), true);
    await page.keyboard.press("Enter");
    await leftRecent.getByText("No recent locations match the filter.", { exact: true }).waitFor();
    assert.equal((await stored(page)).some(({ path }) => path === local), false);
    await page.setViewportSize({ width: 680, height: 640 });
    assert.equal(await leftRecent.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
    await page.evaluate(() => { localStorage.setItem("dirlume.remote-connections", "[]"); });
    await chooseRecent(page, "left", "/nested Dirlume server");
    await leftRecent.getByRole("alert").filter({ hasText: "This saved connection is missing." }).waitFor();
    assert.ok((await stored(page)).some(({ kind, segments }) => kind === "server" && segments.join("/") === "nested"));
    await button(leftRecent, "Back to files").click();
    await leftRecent.waitFor({ state: "hidden" });
    const afterRemove = await openAddressRecent(page, "left");
    assert.equal(await afterRemove.menu.getByRole("option", { name: local, exact: true }).count(), 0);
    await afterRemove.input.press("Escape");
    await afterRemove.input.press("Escape");

    await page.evaluate(({ key, home, sep }) => {
      localStorage.setItem(key, JSON.stringify(Array.from({ length: 100 }, (_, index) => ({
        kind: "local", name: "Remembered " + index, source: "", path: home + sep + index,
      }))));
    }, { key: store, home, sep });
    await page.reload();
    await waitPath(page, "left", home);
    await fileRow(page, "left", "Local folder").dblclick();
    await waitPath(page, "left", local);
    const full = await stored(page);
    assert.equal(full.length, 100);
    assert.equal(full[0].path, local);
    assert.equal(full.at(-1).path, home + sep + "98");
    await openSource(page, "left", "Recent");
    await button(leftRecent, "Clear Recent").click();
    await button(page.getByRole("dialog", { name: "Clear Recent", exact: true }), "Clear Recent").click();
    await leftRecent.getByText("No recent locations yet.", { exact: true }).waitFor();
    await page.reload();
    await waitPath(page, "left", local);
    assert.deepEqual(await stored(page), []);
    await leftRecent.getByText("No recent locations yet.", { exact: true }).waitFor();
    await button(leftRecent, "Back to files").click();
    const afterClear = await openAddressRecent(page, "left");
    await afterClear.menu.getByText("No recent folders for this source.", { exact: true }).waitFor();
    await afterClear.input.press("Escape");
    await afterClear.input.press("Escape");
    await page.setViewportSize({ width: 1180, height: 700 });
    await page.evaluate(() => {
      window.recentFixture.walkSmb = true;
      localStorage.setItem("dirlume.remote-connections", JSON.stringify([
        { kind: "server", id: "server-profile", label: "Saved Server", credential: "SECRET-invitation" },
      ]));
    });
    for (const side of ["left", "right"]) {
      await openSource(page, side, "Home");
      await verifyParentReturn(page, side, "Local folder", local, home);
      await verifyParentReturn(page, side, "fixture.zip", home + sep + "fixture.zip!/", home, true);
      for (const profile of ["Saved FTP", "Saved SFTP"]) {
        await openSource(page, side, "NetBox");
        await fileRow(page, side, profile).dblclick();
        await verifyParentReturn(page, side, "nested", "/nested", "/");
      }
      for (const source of ["Saved Server", "Shared drive"]) {
        await button(filePane(page, side), "Locations for " + side + " pane").click();
        await selectSourceRow(await openSourceSubmenu(sourcePicker(page, side), "Remote computers"), source);
        const root = source === "Shared drive" ? "/Shared drive" : "/";
        await verifyParentReturn(page, side, "nested", root === "/" ? "/nested" : root + "/nested", root);
      }
      if (windows) {
        await openSource(page, side, "SMB");
        await fileRow(page, side, "Saved SMB").dblclick();
        await verifyParentReturn(page, side, "nested", smb + sep + "nested", smb);
      }
      await openSource(page, side, "Collections");
      await verifyParentReturn(page, side, "Fixture collection", "Collections/Fixture collection", "Collections");
    }
    if (windows) await checkRetiredLocations(page, local, downloads);
    await page.close();
    console.log("Verified shared Recent history, persistence, eviction, and provider reconnection for " + platform + ".");
  }
} finally {
  await browser.close();
}
