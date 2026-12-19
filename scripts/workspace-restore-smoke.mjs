import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
const workspaceKey = "dirlume.workspace.v1";
try {
  for (const platform of ["Windows NT 10.0", "X11; Linux x86_64"]) {
    const page = await browser.newPage({ locale: "en-US", userAgent: `Mozilla/5.0 (${platform})`, viewport: { width: 1250, height: 820 } });
    const prefix = platform.startsWith("Windows") ? "C:/fixture" : "/fixture";
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(({ prefix, workspaceKey }) => {
      const nextWorkspace = sessionStorage.getItem("next-workspace-fixture");
      if (nextWorkspace !== null) {
        sessionStorage.removeItem("next-workspace-fixture");
        localStorage.setItem(workspaceKey, nextWorkspace);
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ paneViews: { left: "tree", right: "list" } }));
      }
      const entry = (name) => ({ name, directory: false, link: false, hidden: false, size: 10, modified: null });
      const listing = { entries: [entry("note.md"), entry("second.txt")], omitted: 0 };
      window.workspaceFixture = { shells: [], writes: [], peerRequests: [], sshRequests: [], documentReads: [] };
      const state = window.workspaceFixture;
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command, args = {}) => {
          switch (command) {
            case "locations": return [{ path: prefix + "/home", label: "Home" }, { path: prefix + "/downloads", label: "Downloads" }];
            case "list_directory":
              if (args.path.endsWith("/missing")) throw "Folder removed.";
              return { ...listing, path: args.path, parent: null };
            case "local_document_present":
              if (args.name === "unavailable.txt") throw "Permission denied.";
              return !args.name.startsWith("missing-");
            case "read_text":
              state.documentReads.push(args.name);
              if (args.name === "unavailable.txt") throw "Permission denied.";
              return { text: args.name === "note.md" ? "# Saved workspace preview\n" : "Original content", encoding: "utf8" };
            case "file_icons": return [];
            case "open_terminal": state.shells.push(args.request); return true;
            case "read_ssh_terminal": return new Promise(() => {});
            case "write_terminal": state.writes.push(args.data); return null;
            case "connect_lan_group_peer":
              state.peerRequests.push([args.peer, args.segments]);
              if (sessionStorage.getItem("peer-offline") === "yes") throw "Peer offline.";
              return { id: 41, address: "fixture", origin: "https://fixture", share: args.peer, listing };
            case "list_lan_group_drives":
              if (sessionStorage.getItem("peer-offline") === "yes") throw "Check that Dirlume is running on that computer and try again.";
              return [];
            case "connect_ssh":
              state.sshRequests.push(args);
              return { kind: "connected", id: 52, address: "SFTP fixture", origin: "sftp://fixture", segments: ["work"], listing };
            case "git_pane_location": return [args.path, ""];
            case "git_pane_status":
              if (args.source.directory !== prefix + "/left") throw "notRepository";
              return { root: args.source.directory, prefix: "", head: null, headRef: "refs/heads/test", metadata: null,
                changes: [{ group: "untracked", status: "?", path: "note.md", previousPath: null }] };
            case "scan_local_space":
              args.output.onmessage({ kind: "start", strategy: "walk" });
              args.output.onmessage({ kind: "batch", changes: [
                { parent: 0, name: "nested", directory: true, size: null, allocated: null, shared: false },
                { parent: 1, name: "report.txt", directory: false, size: 128, allocated: 256, shared: false },
                { closed: 1, partial: false, error: null }, { closed: 0, partial: false, error: null },
              ] });
              args.output.onmessage({ kind: "finished" });
              return null;
            default: return null;
          }
        },
      };
    }, { prefix, workspaceKey });
    await page.goto("http://dirlume.test/");
    const left = page.locator("#left-files");
    const right = page.locator("#right-files");
    const item = (list, name) => list.getByRole("option", { name: new RegExp("^" + name) });
    const button = (scope, name) => scope.getByRole("button", { name, exact: true });
    const setSession = (options) => page.evaluate(({ prefix, options }) => {
      const location = (path) => ({ kind: "local", path: prefix + path, parent: null });
      const pane = (path, selected) => ({ place: location(path), history: [location(path)], position: 0, selected, marked: ["second.txt"], filter: "" });
      const value = { panels: { left: pane("/left", "note.md"), right: pane(options.missing ? "/missing" : "/right", "second.txt") },
        active: options.active ?? "left", split: 62, terminalHeight: 32, activeDocument: null, documents: [] };
      if (options.views) value.views = options.views;
      if (options.remote) value.panels.left.remote = options.remote;
      if (options.dock) {
        value.documents = [
          { id: 1, editing: false, file: { place: location("/left"), name: "note.md" } },
          { id: 2, editing: false, file: { place: location("/left"), name: "second.txt" } },
        ];
        value.activeDocument = 2;
        value.documentLayout = { locations: { 1: 0, 2: 1 }, selected: { 0: 1, 1: 2 }, edge: "bottom", size: 60, maximized: null, detached: [] };
      }
      if (options.savedDocuments) {
        value.documents = options.savedDocuments.map(({ id, name, editing }) => ({ id, editing, file: { place: location("/left"), name } }));
        value.activeDocument = options.activeDocument;
        value.documentLayout = options.documentLayout;
      }
      sessionStorage.setItem("peer-offline", options.offline ? "yes" : "no");
      sessionStorage.setItem("next-workspace-fixture", JSON.stringify(value));
    }, { prefix, options });
    const path = (side, suffix) => page.waitForFunction(({ side, path }) => document.getElementById(side + "-path")?.dataset.path === path,
      { side, path: prefix + suffix });
    const terminal = button(page, "Toggle terminal");
    const split = page.getByRole("separator", { name: "Pane divider", exact: true });

    await item(left, "note.md").waitFor();
    await setSession({ active: "right", views: { terminalVisible: true } });
    await page.reload();
    await path("left", "/left");
    await path("right", "/right");
    await page.waitForFunction((directory) => window.workspaceFixture.shells.some((request) => request.directory === directory), prefix + "/right");
    assert.equal(await split.getAttribute("aria-valuenow"), "62");
    assert.equal(await terminal.getAttribute("aria-pressed"), "true");
    assert.equal(await button(page.locator("#left-pane"), "Tree").getAttribute("aria-pressed"), "true");
    assert.equal(await button(page.locator("#right-pane"), "List").getAttribute("aria-pressed"), "true");
    assert.equal(await item(right, "second.txt").getAttribute("data-current"), "true");
    assert.deepEqual(await page.evaluate(() => window.workspaceFixture.writes), []);
    await terminal.click();
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key)).views.terminalVisible === false, workspaceKey);
    await page.reload();
    await path("right", "/right");
    assert.equal(await terminal.getAttribute("aria-pressed"), "false");

    await setSession({ views: { quickView: { source: "left", text: false } } });
    await page.reload();
    const preview = page.getByRole("region", { name: "Quick View", exact: true });
    await preview.getByRole("heading", { name: "Saved workspace preview" }).waitFor();
    assert.equal(await preview.getAttribute("data-pane-side"), "right");
    await path("left", "/left");

    await setSession({ active: "right", views: { gitChanges: { source: "left", path: prefix + "/left" } } });
    await page.reload();
    const changes = page.getByRole("region", { name: "Git Changes", exact: true });
    await changes.getByRole("treeitem", { name: /^note\.md/ }).waitFor();
    assert.equal(await changes.getAttribute("data-pane-side"), "right");

    await setSession({ active: "right", views: { analysis: { right: { root: prefix + "/right", location: prefix + "/right", view: "tree" } } } });
    await page.reload();
    const analysis = page.getByRole("region", { name: "Space Analyzer", exact: true });
    await analysis.getByRole("treegrid", { name: "Space usage", exact: true }).getByText("nested", { exact: true }).waitFor();
    assert.equal(await analysis.getAttribute("data-pane-side"), "right");
    await path("left", "/left");

    await setSession({ dock: true });
    await page.reload();
    const dock = page.getByRole("separator", { name: "Document group divider", exact: true });
    await dock.waitFor();
    assert.equal(await dock.getAttribute("aria-orientation"), "horizontal");
    assert.equal(await dock.getAttribute("aria-valuenow"), "60");
    assert.equal(await button(page, "View second.txt").getAttribute("aria-pressed"), "true");

    const documentTabs = page.getByRole("navigation", { name: "Open documents", exact: true });
    const savedViewer = { id: 1, name: "note.md", editing: false };
    const savedEditor = { id: 2, name: "second.txt", editing: true };
    const missingViewer = { id: 3, name: "missing-viewer.txt", editing: false };
    const missingEditor = { id: 4, name: "missing-editor.txt", editing: true };
    const unavailable = { id: 5, name: "unavailable.txt", editing: true };
    for (const missingActive of [missingViewer, missingEditor]) {
      await setSession({ savedDocuments: [savedViewer, savedEditor, missingViewer, missingEditor, unavailable], activeDocument: missingActive.id,
        documentLayout: { locations: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 0 }, selected: { 0: missingActive.id, 1: 2 },
          edge: "bottom", size: 60, maximized: 0, detached: [], order: [4, 2, 1, 3, 5] } });
      await page.reload();
      await page.getByRole("button", { name: "Edit second.txt", exact: true, pressed: true }).waitFor();
      await page.getByRole("button", { name: "View note.md", exact: true }).waitFor();
      await page.getByRole("button", { name: "Edit unavailable.txt", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: /missing-(viewer|editor)\.txt/ }).count(), 0);
      assert.ok((await page.evaluate(() => window.workspaceFixture.documentReads)).every((name) => !name.startsWith("missing-")));
      await page.waitForFunction((key) => {
        const state = JSON.parse(localStorage.getItem(key));
        return state.documents.length === 3 && state.activeDocument === 2 &&
          state.documentLayout.order.every((id) => id !== 3 && id !== 4);
      }, workspaceKey);
    }
    await setSession({ savedDocuments: [missingViewer, missingEditor], activeDocument: missingEditor.id });
    await page.reload();
    await left.waitFor();
    assert.equal(await documentTabs.count(), 0);
    await path("left", "/left");
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key)).documents.length === 0, workspaceKey);

    const remote = { kind: "lan", peer: "paired:fixture", address: "Fixture laptop", segments: ["Files", "project"] };
    await setSession({ remote, missing: true, offline: true });
    await page.reload();
    await path("left", "/left");
    await path("right", "/downloads");
    const retry = button(page.locator("#left-pane"), "Retry saved folder");
    await retry.waitFor();
    await page.evaluate(() => sessionStorage.setItem("peer-offline", "no"));
    await retry.click();
    await page.waitForFunction(() => document.querySelector("#left-path")?.dataset.path === "/Files/project");
    assert.deepEqual(await page.evaluate(() => window.workspaceFixture.peerRequests.at(-1)), ["paired:fixture", ["Files", "project"]]);
    await retry.waitFor({ state: "detached" });

    await setSession({ remote: { kind: "ssh", profileId: "sftp-profile", address: "SFTP fixture", segments: ["work"] } });
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#left-path")?.dataset.path === "/work");
    await path("right", "/right");
    await page.close();
    console.log(`Verified workspace restore, missing and inaccessible document tabs, layout, and saved LAN/SFTP folders for ${platform}.`);
  }
} finally {
  await browser.close();
}
