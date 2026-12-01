import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const inspectWindow = String.raw`
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PlacementWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect {
        public int Left, Top, Right, Bottom;
    }
    [DllImport("user32.dll")]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
'@
[void][PlacementWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$process = Get-Process -Id ([int]$env:DIRLUME_PLACEMENT_TEST_PID) -ErrorAction Stop
$handle = [IntPtr]::Zero
for ($attempt = 0; $attempt -lt 50 -and $handle -eq [IntPtr]::Zero; $attempt++) {
  $process.Refresh()
  $handle = $process.MainWindowHandle
  if ($handle -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
}
if ($handle -eq [IntPtr]::Zero) { throw 'The test process has no main window handle.' }
if ($env:DIRLUME_PLACEMENT_TEST_BOUNDS) {
  $target = $env:DIRLUME_PLACEMENT_TEST_BOUNDS | ConvertFrom-Json
  if (![PlacementWindow]::SetWindowPos($handle,[IntPtr]::Zero,$target.x,$target.y,$target.width,$target.height,0x14)) {
    throw 'Could not set the test main window bounds.'
  }
}
$bounds = New-Object PlacementWindow+Rect
if (![PlacementWindow]::GetWindowRect($handle,[ref]$bounds)) { throw 'Could not read the test main window bounds.' }
$rect = [Drawing.Rectangle]::FromLTRB($bounds.Left,$bounds.Top,$bounds.Right,$bounds.Bottom)
$work = [Windows.Forms.Screen]::FromRectangle($rect).WorkingArea
@{
  x=$rect.X; y=$rect.Y; width=$rect.Width; height=$rect.Height;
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
