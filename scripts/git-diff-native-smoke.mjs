import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkChangeOutlines } from "./compare-layouts-smoke.mjs";
import { checkToolTitlebar, closeToolWindow, openOptionsWindow } from "./tool-window-smoke.mjs";

const nativeWindowAction = String.raw`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$ui = [System.Windows.Automation.AutomationElement]
$condition = [System.Windows.Automation.AndCondition]::new(
  [System.Windows.Automation.PropertyCondition]::new($ui::NameProperty, $env:DIRLUME_TEST_DIFF_TITLE),
  [System.Windows.Automation.PropertyCondition]::new($ui::ProcessIdProperty, [int]$env:DIRLUME_TEST_DIFF_PROCESS)
)
$element = $ui::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
if (!$element) {
  $ownedWindow = [System.Windows.Automation.AndCondition]::new($condition,
    [System.Windows.Automation.PropertyCondition]::new($ui::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window))
  $element = $ui::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $ownedWindow)
}
if (!$element) { throw "The native tool window was not found." }
$window = $element.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
switch ($env:DIRLUME_TEST_DIFF_ACTION) {
  "minimize" { $window.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized) }
  "maximize" { $window.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Maximized) }
  "restore" { $window.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal) }
  "state" { [string]$window.Current.WindowVisualState }
  "resize" {
    $transform = $element.GetCurrentPattern([System.Windows.Automation.TransformPattern]::Pattern)
    $bounds = $element.Current.BoundingRectangle
    $transform.Move($bounds.X + 14, $bounds.Y + 14)
    $transform.Resize(624, 410)
  }
  "bounds" {
    Add-Type -AssemblyName System.Drawing,System.Windows.Forms
    Add-Type -Namespace DirlumeTest -Name WindowDpi -MemberDefinition @'
[DllImport("user32.dll")]
public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
[DllImport("user32.dll")]
public static extern IntPtr GetWindow(IntPtr window, uint relation);
'@
    [void][DirlumeTest.WindowDpi]::SetThreadDpiAwarenessContext([IntPtr](-4))
    $bounds = $element.Current.BoundingRectangle
    $rect = [Drawing.Rectangle]::FromLTRB([int]$bounds.Left,[int]$bounds.Top,[int]$bounds.Right,[int]$bounds.Bottom)
    $area = [Windows.Forms.Screen]::FromRectangle($rect).WorkingArea
    @{x=$bounds.X;y=$bounds.Y;width=$bounds.Width;height=$bounds.Height;state=[string]$window.Current.WindowVisualState;
      owned=([DirlumeTest.WindowDpi]::GetWindow([IntPtr]$element.Current.NativeWindowHandle,4) -ne [IntPtr]::Zero);
      area=@{x=$area.X;y=$area.Y;width=$area.Width;height=$area.Height}} | ConvertTo-Json -Compress
  }
  "close" { $window.Close() }
}
`;

export function nativeToolWindowAction(processId, title, action) {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", nativeWindowAction], {
    windowsHide: true, timeout: 12_000,
    env: { ...process.env, DIRLUME_TEST_DIFF_TITLE: title, DIRLUME_TEST_DIFF_PROCESS: String(processId), DIRLUME_TEST_DIFF_ACTION: action },
  });
}

export async function testNativeGitDiffWindow(main, root, processId, navigate) {
  const repository = join(root, "diff-window-repo");
  const folder = "a-nested-folder-with-a-long-name-for-the-path-disclosure";
  const file = "window-diff-example.ts";
  const path = folder + "/" + file;
  const title = "Show diff · " + file;
  await mkdir(join(repository, folder), { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repository, "-c", "user.name=Dirlume Test",
    "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false",
    ...args], { windowsHide: true });
  const write = (text) => writeFile(join(repository, path),
    `const changed = "${text}";\nconst unchanged = 23;\n`);
  git("init", "-q");
  await write("Committed line");
  git("add", "--", path);
  git("commit", "-qm", "Fixture");
  await write("Staged line");
  git("add", "--", path);
  await write("Working line " + "long change ".repeat(60) + "End of working line");
  await writeFile(join(repository, folder, "other.txt"), "Another file\n");

  const windowAction = async (action, windowTitle = title) => nativeToolWindowAction(processId, windowTitle, action);
  const open = async (trigger, windowTitle = title) => {
    const [tool] = await Promise.all([main.context().waitForEvent("page", { timeout: 20000 }), trigger()]);
    tool.setDefaultTimeout(8000);
    await tool.getByRole("main", { name: "Show diff", exact: true }).getByLabel("File differences", { exact: true }).waitFor();
    assert.equal(await tool.title(), windowTitle);
    await checkToolTitlebar(tool, windowTitle);
    assert.equal(await tool.getByRole("button", { name: "Close", exact: true }).count(), 0);
    assert.equal(await main.getByRole("dialog", { name: "Show diff", exact: true }).count(), 0);
    return tool;
  };
  const containsLine = (tool, line) => tool.locator(".diff-text").filter({ hasText: line }).first().waitFor();
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  await navigate("left", join(repository, folder));
  const left = main.locator("#left-files");
  const row = left.getByRole("option", { name: new RegExp("^" + file) });
  await row.click();
  await left.press("Control+k");
  const review = main.getByRole("region", { name: "Git Changes", exact: true });
  const unstagedGroup = review.getByRole("group", { name: "Unstaged", exact: true });
  const unstaged = unstagedGroup.getByRole("treeitem", { name: new RegExp(file) });
  const unstagedFolder = unstagedGroup.getByRole("treeitem", { name: `${folder} 1 file`, exact: true });
  await unstagedFolder.press("ArrowLeft");
  await unstaged.waitFor({ state: "hidden" });
  await unstagedFolder.click();
  await unstaged.waitFor();
  const tool = await open(() => unstaged.press("Control+d"));
  const selector = tool.getByRole("combobox", { name: "Change to compare", exact: true });
  assert.equal(await selector.inputValue(), "unstaged");
  await containsLine(tool, "Working line");
  const diffText = tool.getByLabel("File differences", { exact: true });
  await diffText.locator(".diff-text .syntax-keyword").first().waitFor();
  await diffText.locator(".diff-text mark .syntax-string").first().waitFor();
  await diffText.locator(".diff-text .syntax-number").first().waitFor();
  await button(tool, "Options").click();
  await tool.getByRole("combobox", { name: "Layout", exact: true }).selectOption("side-by-side");
  await tool.getByRole("checkbox", { name: "Show change connectors", exact: true }).check();
  const change = diffText.locator(".diff-block[data-change]").first();
  await checkChangeOutlines(change, ["left", "right"]);
  const wrap = tool.getByRole("checkbox", { name: "Wrap long lines", exact: true });
  const horizontal = tool.getByRole("region", { name: "Scroll comparison horizontally", exact: true });
  await wrap.uncheck();
  await horizontal.waitFor();
  await horizontal.evaluate((track) => { track.scrollLeft = track.scrollWidth; });
  await tool.waitForFunction(() => parseFloat(document.querySelector(".comparison").style.getPropertyValue("--diff-scroll-x")) > 0);
  await checkChangeOutlines(change, ["left", "right"]);
  await wrap.check();
  await horizontal.waitFor({ state: "hidden" });
  await button(tool, "Options").press("Escape");
  const details = button(tool, "Details");
  await details.press("Enter");
  const paths = tool.getByRole("group", { name: "Details", exact: true });
  await paths.getByText(path, { exact: true }).waitFor();
  const repositoryPath = await paths.locator("dd").last().textContent();
  assert.equal(repositoryPath.replaceAll("\\", "/"), repository.replaceAll("\\", "/"));
  await details.press("Tab");
  assert.equal(await paths.getByText(path, { exact: true }).evaluate((element) => document.activeElement === element), true);
  await tool.keyboard.press("Escape");
  await paths.waitFor({ state: "hidden" });
  assert.equal(tool.isClosed(), false);
  await selector.focus();
  await selector.selectOption("staged");
  await containsLine(tool, "Committed line");
  assert.equal(await selector.evaluate((element) => document.activeElement === element), true);
  await button(tool, "Options").click();
  await tool.getByRole("combobox", { name: "Layout", exact: true }).selectOption("unified");
  assert.equal(await tool.getByLabel("File differences", { exact: true }).getAttribute("data-layout"), "unified");
  await diffText.locator(".diff-unified .syntax-keyword").first().waitFor();
  await diffText.locator(".diff-unified mark .syntax-string").first().waitFor();
  await button(tool, "Options").press("Escape");
  assert.equal(await button(tool, "Options").getAttribute("aria-expanded"), "false");

  await windowAction("minimize");
  const other = left.getByRole("option", { name: /^other\.txt/ });
  await other.click();
  await button(review, "Close Git Changes").click();
  await windowAction("restore");
  await windowAction("resize");
  await tool.waitForFunction(() => innerWidth < 700);
  const bounds = await tool.locator(".comparison-toolbar").boundingBox();
  for (const control of [details, selector, button(tool, "Options"), button(tool, "Next")]) {
    const rect = await control.boundingBox();
    assert.ok(rect && bounds && rect.x >= bounds.x && rect.x + rect.width <= bounds.x + bounds.width);
  }
  const saved = JSON.parse(await windowAction("bounds"));
  await windowAction("maximize");
  assert.equal(JSON.parse(await windowAction("bounds")).state, "Maximized");
  assert.equal(await selector.inputValue(), "staged");
  await closeToolWindow(tool, () => button(tool, "Next").press("Escape"));
  await main.waitForFunction(() => document.hasFocus());
  assert.equal(await other.getAttribute("data-current"), "true");
  assert.equal(await main.locator("#left-path").getAttribute("data-path"), join(repository, folder));

  const menu = main.getByRole("menu", { name: "File actions", exact: true });
  await main.bringToFront();
  await row.click();
  await left.press("Shift+F10");
  await menu.getByRole("menuitem", { name: "Git", exact: true }).press("ArrowRight");
  const action = menu.getByRole("menu", { name: "Git", exact: true }).getByRole("menuitem", { name: "Show diff", exact: true });
  const fileTool = await open(() => action.press("Enter"));
  await containsLine(fileTool, "Staged line");
  assert.equal(JSON.parse(await windowAction("bounds")).state, "Maximized");
  await windowAction("restore");
  await fileTool.waitForFunction(() => innerWidth < 700);
  const restored = JSON.parse(await windowAction("bounds"));
  for (const key of ["x", "y", "width", "height"]) {
    assert.ok(Math.abs(restored[key] - saved[key]) <= 2, `Restored ${key} (${restored[key]}) should match ${saved[key]}.`);
  }
  await closeToolWindow(fileTool, () => fileTool.getByLabel("File differences", { exact: true }).press("Escape"));
  await main.waitForFunction(() => document.hasFocus());
  assert.equal(await row.getAttribute("data-current"), "true");
  console.log("Verified native Git diff windows, syntax colors in both layouts, and restoration of maximized and normal bounds.");

  await left.press("Control+k");
  await unstaged.click();
  const totalTimes = [];
  for (let cycle = 1; cycle <= 10; cycle++) {
    const contents = `Working line ${cycle}`;
    await write(contents);
    const start = Date.now();
    const preview = await open(() => unstaged.press("Control+d")).catch((error) => {
      throw new Error(`Could not reopen the working diff in cycle ${cycle}.`, { cause: error });
    });
    await containsLine(preview, contents);
    totalTimes.push(Date.now() - start);
    await closeToolWindow(preview, () => windowAction("close"));
    assert.equal(main.context().pages().length, 1, "The closed preview WebView should be discarded.");
  }
  git("add", "--", path);
  const staged = review.getByRole("group", { name: "Staged", exact: true }).getByRole("treeitem", { name: new RegExp(file) });
  await staged.click();
  const showDiff = button(review, "Show diff");
  const stagedPreview = await open(() => showDiff.click()).catch((error) => {
    throw new Error("Could not open the staged diff after staging the new contents.", { cause: error });
  });
  await containsLine(stagedPreview, "Working line 10");
  await closeToolWindow(stagedPreview, () => windowAction("close"));
  const untracked = review.getByRole("group", { name: "Untracked", exact: true }).getByRole("treeitem", { name: /other\.txt/ });
  await untracked.click();
  const otherTitle = "Show diff · other.txt";
  const untrackedPreview = await open(() => showDiff.click(), otherTitle).catch((error) => {
    throw new Error("Could not open the untracked file's diff.", { cause: error });
  });
  await containsLine(untrackedPreview, "Another file");
  await closeToolWindow(untrackedPreview, () => windowAction("close", otherTitle));
  console.log(`Verified fresh edits, staging, an untracked file, and ten independent diff opens (${totalTimes.join(", ")} ms).`);

  async function updateCloseShortcut(binding, replacement) {
    const settings = await openOptionsWindow(main);
    const search = settings.getByRole("searchbox", { name: "Search settings" });
    await search.fill("Close Diff");
    await search.press("Enter");
    if (binding && !replacement) await button(settings, `Remove ${binding} from Close Diff`).click();
    else {
      await button(settings, binding ? `Change ${binding} for Close Diff` : "Add shortcut for Close Diff").click();
      await settings.locator("[data-shortcut-capture]").press(replacement);
    }
    await closeToolWindow(settings, () => button(settings, "Done").click());
  }
  await updateCloseShortcut("Escape", "Alt+8");
  const remapped = await open(() => showDiff.click(), otherTitle);
  const remappedContents = remapped.getByLabel("File differences", { exact: true });
  await remappedContents.press("Escape");
  assert.equal(await remappedContents.isVisible(), true);
  await closeToolWindow(remapped, () => remappedContents.press("Alt+8"));
  await updateCloseShortcut("Alt+8");
  const unassigned = await open(() => showDiff.click(), otherTitle);
  const unassignedContents = unassigned.getByLabel("File differences", { exact: true });
  await unassignedContents.press("Escape");
  await unassignedContents.press("Alt+8");
  assert.equal(await unassignedContents.isVisible(), true);
  await closeToolWindow(unassigned, () => windowAction("close", otherTitle));
  await updateCloseShortcut(undefined, "Escape");
  console.log("Verified that Escape dismisses toolbar menus before closing Show diff and that Close Diff can be changed, disabled, and restored.");

  await button(review, "Close Git Changes").click();
  const originalName = "before-rename.txt";
  const renamedName = "after-rename.txt";
  const removedName = "deleted-history.txt";
  const addedName = "added-history.txt";
  const renamedText = "This content survives the rename.\n";
  await write("Committed parent line");
  await writeFile(join(repository, originalName), renamedText);
  await writeFile(join(repository, removedName), "Deleted in the next commit\n");
  git("add", "--", path, originalName, removedName);
  git("commit", "-qm", "Historical parent");
  const parent = git("rev-parse", "HEAD").toString().trim();
  await write("Committed target line");
  git("mv", "--", originalName, folder + "/" + renamedName);
  git("rm", "--", removedName);
  await writeFile(join(repository, addedName), "Added in this commit\n");
  git("add", "--", path, addedName);
  git("commit", "-qm", "Historical target");
  const commit = git("rev-parse", "HEAD").toString().trim();
  await write("Dirty line excluded from historical diff");

  await left.click();
  await button(main, "Git View").click();
  const history = main.getByRole("region", { name: "Commit history", exact: true });
  await history.getByRole("button", { name: /^Historical target/ }).click();
  const changedPath = (name) => history.locator(".git-changed-file").getByText(name, { exact: true });
  const openHistory = (name, revision = commit) =>
    open(() => changedPath(name).dblclick(), `Show diff · ${name} · ${revision.slice(0, 12)}`);
  const historical = await openHistory(file);
  await containsLine(historical, "Committed parent line");
  await containsLine(historical, "Committed target line");
  assert.equal(await historical.getByText("Dirty line excluded from historical diff", { exact: false }).count(), 0);
  await historical.locator(`code[title="${parent}"]`).waitFor();
  await historical.locator(`code[title="${commit}"]`).waitFor();
  const historicalDiff = historical.getByLabel("File differences", { exact: true });
  await button(historical, "Options").click();
  for (const layout of ["unified", "side-by-side"]) {
    await historical.getByRole("combobox", { name: "Layout", exact: true }).selectOption(layout);
    assert.equal(await historicalDiff.getAttribute("data-layout"), layout);
    await historicalDiff.locator(".removed mark .syntax-string").first().waitFor();
    await historicalDiff.locator(".added mark .syntax-string").first().waitFor();
    await historicalDiff.locator(".syntax-number").filter({ hasText: "23" }).first().waitFor();
  }
  await button(historical, "Options").click();
  await closeToolWindow(historical, () => historicalDiff.press("Escape"));

  for (const [name, content] of [[addedName, "Added in this commit"], [removedName, "Deleted in the next commit"]]) {
    const change = await openHistory(name);
    await change.getByText("File absent at this revision.", { exact: true }).waitFor();
    await containsLine(change, content);
    await closeToolWindow(change, () => change.getByLabel("File differences", { exact: true }).press("Escape"));
  }
  const renamed = await openHistory(renamedName);
  const renameHeaders = renamed.locator(".comparison-head .comparison-path-label");
  assert.deepEqual((await renameHeaders.allTextContents()).map((path) => path.replaceAll("\\", "/")),
    [join(repository, originalName), join(repository, folder, renamedName)].map((path) => path.replaceAll("\\", "/")));
  assert.equal(await renamed.getByRole("button", { name: "Copy file path", exact: true }).count(), 2);
  await closeToolWindow(renamed, () => renamed.getByLabel("File differences", { exact: true }).press("Escape"));
  await history.getByRole("button", { name: /^Fixture/ }).click();
  const first = git("rev-list", "--max-parents=0", "HEAD").toString().trim();
  const rootCommit = await openHistory(file, first);
  await rootCommit.getByText("Empty tree", { exact: true }).waitFor();
  await containsLine(rootCommit, "Committed line");
  await closeToolWindow(rootCommit, () => rootCommit.getByLabel("File differences", { exact: true }).press("Escape"));

  await history.getByRole("button", { name: /^Historical target/ }).click();
  const commitRow = history.locator(".git-changed-file button").filter({ hasText: file });
  const rowMenu = (page) => page.getByRole("menu", { name: `Git actions for ${path}`, exact: true });
  await commitRow.press("Shift+F10");
  const contextDiff = await open(() => rowMenu(main).getByRole("menuitem", { name: "Show change", exact: true }).click(),
    `Show diff · ${file} · ${commit.slice(0, 12)}`);
  await containsLine(contextDiff, "Committed target line");
  assert.equal(await main.getByRole("dialog", { name: "Change preview", exact: true }).count(), 0);

  async function inspector(trigger, windowTitle) {
    const [tool] = await Promise.all([main.context().waitForEvent("page", { timeout: 20000 }), trigger()]);
    tool.setDefaultTimeout(8000);
    await tool.locator("main.git-inspection-window").waitFor();
    assert.equal(await tool.title(), windowTitle);
    await checkToolTitlebar(tool, windowTitle);
    return tool;
  }
  await main.bringToFront();
  await commitRow.press("Shift+F10");
  const blameTitle = `Git blame · Text Viewer · ${file}`;
  const blame = await inspector(() => rowMenu(main).getByRole("menuitem", { name: "Show blame", exact: true }).click(), blameTitle);
  const attributed = blame.getByRole("button", { name: /^Show commit details for line 1:/ });
  await attributed.waitFor();
  await windowAction("resize", blameTitle);
  await blame.waitForFunction(() => innerWidth < 700);
  assert.equal(main.context().pages().length, 3);
  await attributed.click();
  const originatingRow = blame.locator(".git-changed-file button").filter({ hasText: file });
  await originatingRow.press("Shift+F10");
  const nested = await open(() => rowMenu(blame).getByRole("menuitem", { name: "Show change", exact: true }).click(),
    `Show diff · ${file} · ${commit.slice(0, 12)}`);
  await containsLine(nested, "Committed target line");
  await closeToolWindow(nested, () => nested.getByLabel("File differences", { exact: true }).press("Escape"));
  await blame.bringToFront();
  await button(blame, "Back to line 1").press("Escape");
  assert.equal(await attributed.evaluate((row) => document.activeElement === row), true);

  await main.bringToFront();
  await button(history, "File history").click();
  await history.getByRole("textbox", { name: "Path relative to the repository", exact: true }).fill(path);
  await button(history, "Show history").click();
  const previewPane = main.getByRole("region", { name: "File revision preview", exact: true });
  await previewPane.getByLabel("File differences", { exact: true }).waitFor();
  assert.equal(contextDiff.isClosed(), false);
  assert.equal(blame.isClosed(), false);
  const snapshot = await inspector(() => button(previewPane, "Show revision").click(), `Show revision · ${file} · ${commit.slice(0, 12)}`);
  const revisionText = snapshot.getByRole("region", { name: "File revision text", exact: true }).locator(".cm-scroller");
  assert.match(await revisionText.textContent(), /Committed target line/);
  await closeToolWindow(snapshot, () => revisionText.press("F10"));
  await main.bringToFront();
  const compare = await inspector(() => button(previewPane, "Compare with revision…").click(), `Compare with revision… · ${file}`);
  await compare.getByRole("combobox", { name: "Comparison revision", exact: true }).selectOption("");
  await compare.getByRole("textbox", { name: "Full commit ID", exact: true }).fill(parent);
  await button(compare, "Compare").click();
  await containsLine(compare, "Committed parent line");
  await containsLine(compare, "Committed target line");
  await closeToolWindow(compare, () => compare.getByLabel("File differences", { exact: true }).press("Escape"));
  assert.equal(blame.isClosed(), false);
  await closeToolWindow(blame, () => attributed.press("F10"));
  assert.equal(contextDiff.isClosed(), false);
  await closeToolWindow(contextDiff, () => contextDiff.getByLabel("File differences", { exact: true }).press("Escape"));
  assert.equal(main.isClosed(), false);
  await main.bringToFront();
  await button(previewPane, "Close Git View").click();
  console.log("Verified independent historical diff windows, the recorded parent and commit, add/delete/rename, and the root baseline.");
  console.log("Verified independent Git context diff, blame, revision text, and comparison windows with simultaneous use of the main window.");
}
