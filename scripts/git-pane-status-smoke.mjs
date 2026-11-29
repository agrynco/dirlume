import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { pickSource, sourcePicker } from "./pane-source-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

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
  const staged = review.getByRole("group", { name: "Staged", exact: true }).getByRole("option", { name: /^note ł\.txt/ });
  const unstaged = review.getByRole("group", { name: "Unstaged", exact: true }).getByRole("option", { name: /^note ł\.txt/ });
  const untracked = review.getByRole("group", { name: "Untracked", exact: true }).getByRole("option", { name: /^fresh\.txt/ });
  await staged.waitFor();
  assert.equal(await focusIs(staged), true);
  await staged.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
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
  await review.getByRole("option", { name: /^elsewhere\/added-after-refresh\.txt/ }).waitFor();
  assert.equal(await unstaged.getAttribute("aria-selected"), "true");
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
  await rightFiles.getByRole("option", { name: /^nested\.txt/ }).click({ button: "right" });
  const fileMenu = page.getByRole("menu", { name: "File actions", exact: true });
  await fileMenu.getByRole("menuitem", { name: "Git", exact: true }).hover();
  await fileMenu.getByRole("menuitem", { name: "Git Changes", exact: true }).click();
  assert.equal(await review.getAttribute("data-pane-side"), "left");
  await staged.waitFor();
  await review.getByRole("option", { name: /^folder\/deleted\.txt/ }).waitFor();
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
      const entry = (name, directory = false) => ({ name, directory, link: false, hidden: false, size: 12, modified: null });
      const change = (group, status, path, previousPath = null) => ({ group, status, path, previousPath });
      const note = "note ł.txt";
      const changes = [change("staged", "M", note), change("unstaged", "M", note), change("untracked", "?", "fresh.txt"),
        change("unstaged", "D", "folder/deleted.txt"), change("staged", "A", "added.txt"),
        change("staged", "R", "renamed.txt", "before.txt"), change("unstaged", "U", "conflict.txt")];
      const content = (text) => ({ state: "available", text });
      const entries = [entry(note), entry("folder", true), ...["ignored.txt", "fresh.txt", "added.txt", "renamed.txt", "conflict.txt"].map((name) => entry(name))];
      window.fixture = { root, nested, other, lastRead: null, fail: false, delay: false };
      const initialStatus = new Promise((resolve) => { window.fixture.releaseInitial = resolve; });
      if (sessionStorage.getItem("git-pane-status-loaded")) window.fixture.releaseInitial();
      sessionStorage.setItem("git-pane-status-loaded", "yes");
      window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (command, args) => {
        switch (command) {
          case "locations": return [{ label: "Home", path: root }, { label: "Downloads", path: other }];
          case "list_directory": return { path: args.path, parent: null,
            entries: args.path === nested ? [entry("nested.txt")] : entries, omitted: 0 };
          case "file_icons": return args.items.map(() => null);
          case "ssh_profiles": return [{ id: "ssh", label: "Linux fixture", host: "fixture", port: 22 }];
          case "ftp_profiles": return [];
          case "connect_ssh": return { kind: "connected", id: 37, address: "Linux fixture", origin: "sftp://fixture",
            segments: ["remote"], listing: { entries: [entry(note)], omitted: 0, elevated: false } };
          case "list_ssh": return { entries: [entry(note)], omitted: 0, elevated: false };
          case "git_pane_status": {
            await initialStatus;
            const ssh = args.source.kind === "ssh";
            if (ssh && window.fixture.fail) throw "unreadable";
            if (!ssh && window.fixture.reviewError) throw window.fixture.reviewError;
            if (!ssh && ![root, nested].includes(args.source.directory)) throw "notRepository";
            if (!ssh && window.fixture.delay) await new Promise((resolve) => { window.fixture.release = resolve; });
            return { root: ssh ? "/remote" : root, prefix: args.source.directory === nested ? "folder/" : "",
              headRef: ssh ? "refs/heads/remote-topic" : "refs/heads/local-main",
              head: window.fixture.unborn ? null : head, metadata: null, changes: window.fixture.clean ? [] : window.fixture.reviewExtra
                ? [...changes, change("untracked", "?", "elsewhere/added-after-refresh.txt")] : changes };
          }
          case "git_pane_read": {
            const { source, root: readRoot, request } = args;
            window.fixture.lastRead = args;
            if (readRoot !== (source.kind === "ssh" ? "/remote" : root)) throw "wrong root";
            if (request.kind === "diff") return changes.filter(({ path }) => path === request.path).map((change) => ({ change,
              versions: change.group === "staged" ? { left: content("Committed line"), right: content("Staged line") } :
                { left: change.group === "untracked" ? { state: "missing" } : content("Staged line"), right: content("Working line") } }));
            if (request.kind === "compare") return { left: content("Committed line"), right: content("Working line") };
            if (request.kind === "history") return { commits: [{ hash: head, shortHash: "aaaaaaa", subject: "Initial file",
              author: "Fixture Author", date: "2026-11-28T01:00:00Z", parent: null, merge: false,
              change: { path: request.path, previousPath: null, status: "A" } }], nextOffset: null };
            if (request.kind === "revision") return content("Committed line");
            return null;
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
    await verifyRepositoryReview(page, leftFiles, rightFiles);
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
    await diff.locator(".diff-text").filter({ hasText: "Staged line" }).waitFor();
    await diff.getByRole("combobox", { name: "Change to compare" }).selectOption("unstaged");
    await diff.locator(".diff-text").filter({ hasText: "Working line" }).waitFor();
    await button(diff, "Options").click();
    await diff.getByRole("combobox", { name: "Layout", exact: true }).selectOption("unified");
    assert.equal(await diff.getByLabel("File differences", { exact: true }).getAttribute("data-layout"), "unified");
    await button(diff, "Close").click();
    await page.waitForFunction(() => document.activeElement?.id === "left-files");
    const remoteNote = rightFiles.getByRole("option", { name: /^note ł\.txt/ });
    await remoteNote.click({ button: "right" });
    await action("Compare with HEAD");
    const compare = page.getByRole("dialog", { name: "Compare with HEAD" });
    await compare.getByLabel("File differences", { exact: true }).waitFor();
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
    await button(right, "Refresh folder").click();
    await right.getByText("Git status unavailable", { exact: true }).waitFor();
    await remoteNote.waitFor();
    await page.evaluate(() => { window.fixture.delay = true; });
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
    await page.evaluate(() => { window.fixture.delay = false; window.fixture.unborn = true; });
    await openLocation("Home", "root");
    await left.getByText("local-main · No commits yet", { exact: true }).waitFor();
    await note.waitFor();
    await note.click({ button: "right" });
    await action("Compare with HEAD");
    await compare.getByText("This repository has no commits yet.", { exact: true }).waitFor();
    await button(compare, "Close").click();
    await left.locator(".file-columns .col-git").click({ button: "right" });
    await page.getByRole("menuitemcheckbox", { name: "Git", exact: true }).click();
    await left.locator(".file-columns .col-git").waitFor({ state: "hidden" });
    await page.reload();
    await left.getByText("local-main", { exact: true }).waitFor();
    assert.equal(await left.locator(".file-columns .col-git").count(), 0);
    await page.close();
  }
  console.log("Verified local and SSH Git pane statuses, repository-wide review from both panes, shared comparisons, focus restoration, and unavailable states.");
} finally {
  await browser.close();
}
