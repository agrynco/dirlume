import assert from "node:assert/strict";

export async function verifyFindResultsContext(find) {
  const results = find.getByRole("listbox", { name: "Search results", exact: true });
  await results.focus();
  await results.press("Home");
  const first = await results.inputValue();
  const option = results.getByRole("option");
  const selected = await option.first().boundingBox();
  const unselected = await option.nth(1).boundingBox();
  const list = await results.boundingBox();
  assert.ok(selected && unselected && list);

  await results.evaluate((element) => {
    const stop = new AbortController();
    window.findContextTest = { events: [], stop };
    const record = (event) => {
      if (!element.contains(event.target) || event.type === "keydown" && !["ContextMenu", "F10"].includes(event.key)) return;
      window.findContextTest.events.push([event.type, event.defaultPrevented]);
    };
    for (const name of ["contextmenu", "keydown"]) window.addEventListener(name, record, { signal: stop.signal });
  });
  const page = find.page();
  try {
    for (const [x, y] of [[selected.x + 10, selected.y + selected.height / 2],
      [unselected.x + 10, unselected.y + unselected.height / 2], [list.x + 10, list.y + list.height - 8]]) {
      await page.mouse.click(x, y, { button: "right" });
    }
    await results.press("Shift+F10");
    await results.press("ContextMenu");
    const events = await page.evaluate(() => window.findContextTest.events);
    assert.deepEqual(events.filter(([type]) => type === "contextmenu").slice(0, 3), Array(3).fill(["contextmenu", true]));
    assert.deepEqual(events.filter(([type]) => type === "keydown"), Array(2).fill(["keydown", true]));
    const mask = find.getByRole("textbox", { name: "File mask", exact: true });
    assert.equal(await mask.evaluate((input) =>
      input.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))), false);
    const textMenu = find.getByRole("menu", { name: "Text actions", exact: true });
    await textMenu.getByRole("menuitem", { name: "Paste", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await textMenu.waitFor({ state: "hidden" });
    assert.equal(await mask.evaluate((input) => document.activeElement === input), true);
    await results.press("Home");
    await results.press("ArrowDown");
    assert.notEqual(await results.inputValue(), first);
    await results.press("Home");
    assert.equal(await results.inputValue(), first);
  } finally {
    await page.evaluate(() => {
      window.findContextTest.stop.abort();
      delete window.findContextTest;
    });
  }
}
