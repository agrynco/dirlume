import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const inspectWindow = String.raw`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms
$ui = [System.Windows.Automation.AutomationElement]
$condition = [System.Windows.Automation.AndCondition]::new(
  [System.Windows.Automation.PropertyCondition]::new($ui::NameProperty, 'Dirlume'),
  [System.Windows.Automation.PropertyCondition]::new($ui::ProcessIdProperty, [int]$env:DIRLUME_PLACEMENT_TEST_PID)
)
$element = $ui::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
if (!$element) { throw 'The test main window was not found.' }
if ($env:DIRLUME_PLACEMENT_TEST_BOUNDS) {
  $target = $env:DIRLUME_PLACEMENT_TEST_BOUNDS | ConvertFrom-Json
  $transform = $element.GetCurrentPattern([System.Windows.Automation.TransformPattern]::Pattern)
  $transform.Resize($target.width, $target.height)
  $transform.Move($target.x, $target.y)
}
$bounds = $element.Current.BoundingRectangle
$rect = [Drawing.Rectangle]::new($bounds.X, $bounds.Y, $bounds.Width, $bounds.Height)
$work = [Windows.Forms.Screen]::FromRectangle($rect).WorkingArea
@{
  x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height;
  area=@{x=$work.X;y=$work.Y;width=$work.Width;height=$work.Height}
} | ConvertTo-Json -Compress
`;

export async function testMainWindowPlacement({ page, startDesktop, exitDesktop, pid, storage }) {
  const path = join(storage, "webview", "main-window-placement.json");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const nativeBounds = (target) => JSON.parse(execFileSync("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", inspectWindow], {
      windowsHide: true, encoding: "utf8", timeout: 12_000,
      env: { ...process.env, DIRLUME_PLACEMENT_TEST_PID: String(pid()),
        DIRLUME_PLACEMENT_TEST_BOUNDS: target ? JSON.stringify(target) : "" },
    }));
  const placement = async () => JSON.parse(await readFile(path, "utf8"));
  const assertBounds = (expected) => {
    const actual = nativeBounds();
    for (const key of ["x", "y", "width", "height"]) {
      assert.ok(Math.abs(expected[key] - actual[key]) <= 3, `${key}: expected ${expected[key]}, got ${actual[key]}`);
    }
  };

  await assert.rejects(readFile(path), { code: "ENOENT" });
  await button("Maximize window").waitFor();
  const original = nativeBounds();
  assert.ok(original.width >= 760 && original.height >= 460);
  const { area } = original;
  const normal = nativeBounds({ x: area.x + 34, y: area.y + 41, width: 918, height: 543 });
  await button("Maximize window").click();
  await button("Restore window").waitFor();
  await exitDesktop(page);
  assert.equal((await placement()).maximized, true);

  page = await startDesktop();
  await button("Restore window").click();
  await button("Maximize window").waitFor();
  assertBounds(normal);
  await exitDesktop(page, true);
  const savedNormal = await placement();
  assert.equal(savedNormal.maximized, false);

  page = await startDesktop();
  await button("Maximize window").waitFor();
  assertBounds(normal);
  await exitDesktop(page);
  await writeFile(path, JSON.stringify({ ...savedNormal, normal: { ...savedNormal.normal, origin: [90000, 90000] } }));

  page = await startDesktop();
  await button("Maximize window").waitFor();
  const visible = nativeBounds();
  assert.ok(visible.x >= visible.area.x && visible.y >= visible.area.y);
  assert.ok(visible.x + visible.width <= visible.area.x + visible.area.width + 3);
  assert.ok(visible.y + visible.height <= visible.area.y + visible.area.height + 3);
  nativeBounds(original);
  console.log("Verified native main window placement, F10, title-bar close, maximized restore, and missing-monitor fallback.");
  return page;
}
