const folders = new Set(["Home", "Desktop", "Documents", "Downloads"]);

export function sourcePicker(page, side) {
  return page.getByRole("group", { name: (side === "left" ? "Left" : "Right") + " pane sources", exact: true });
}

export async function openSourcePicker(page, side) {
  const pane = page.getByRole("region", { name: side + " pane", exact: true });
  await pane.getByRole("button", { name: "Locations for " + side + " pane", exact: true }).click();
  return sourcePicker(page, side);
}

export async function selectSourceRow(popup, name) {
  const row = popup.getByRole("button", { name, exact: typeof name === "string" });
  const next = popup.getByRole("button", { name: "Next page", exact: true });
  while (!await row.isVisible() && await next.count() && await next.isEnabled()) await next.click();
  await row.click();
}

export async function openSourceSubmenu(picker, label) {
  await selectSourceRow(picker.locator(".pane-source-popup:not(.pane-source-submenu)"), label);
  return picker.locator(".pane-source-submenu");
}

export async function pickSource(picker, name) {
  const popup = folders.has(name) ? await openSourceSubmenu(picker, "User folders") :
    picker.locator(".pane-source-popup:not(.pane-source-submenu)");
  await selectSourceRow(popup, name);
}
