async ({ upgraded, reject, portable, replacementFailure, checkClipboard, checkScreenColor, fixtureDirectory,
  version, highlights, previousHighlights, restartCheck, offlineLaunch, debian }) => {
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  const report = (error) => invoke("updater_fixture_result", { error });
  const record = (phase) => invoke("updater_fixture_phase", { phase });
  async function waitFor(phase, read, { recordPhase = true } = {}) {
    if (recordPhase) await record(phase);
    for (let attempt = 0; attempt < 450; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for ${phase}.`);
  }

  const preferenceKey = "dirlume.preferences.v1";
  async function verifyClipboard() {
    await record("the native text clipboard round trip");
    const sample = "Dirlume clipboard smoke test";
    let timeout;
    const roundTrip = async () => {
      await invoke("copy_path", { path: sample });
      return invoke("clipboard_text");
    };
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("The native text clipboard did not respond.")), 8000);
    });
    try {
      if (await Promise.race([roundTrip(), deadline]) !== sample) {
        throw new Error("The native clipboard did not return the copied text.");
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  async function checkTooltip(control, expected) {
    const pointer = (type) => control.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    pointer("pointerover");
    if (expected) {
      await waitFor("the refresh tooltip", () => document.getElementById("dirlume-tooltip")?.textContent === expected);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 525));
      if (document.getElementById("dirlume-tooltip")) throw new Error("The visible NetBox label and shortcut showed a redundant tooltip.");
    }
    pointer("pointerout");
  }
  async function checkOptionalStatusBar() {
    const workspace = document.querySelector(".workspace");
    const app = workspace.closest(".app");
    const spaceBelowWorkspace = () => app.getBoundingClientRect().bottom - workspace.getBoundingClientRect().bottom;
    const fullSpace = spaceBelowWorkspace();
    function apply(showStatusBar) {
      const oldValue = localStorage.getItem(preferenceKey);
      const newValue = JSON.stringify({ ...JSON.parse(oldValue ?? "{}"), showStatusBar });
      localStorage.setItem(preferenceKey, newValue);
      window.dispatchEvent(new StorageEvent("storage", { key: preferenceKey, oldValue, newValue }));
    }
    apply(false);
    const grip = await waitFor("the resize marker in File actions", () => document.querySelector(".actionbar-row > .window-resize-marker"));
    const hitArea = grip.getBoundingClientRect();
    const actions = grip.parentElement.querySelector(".actionbar").getBoundingClientRect();
    const frame = app.getBoundingClientRect();
    const reclaimed = fullSpace - spaceBelowWorkspace();
    const overlap = actions.right - hitArea.left;
    const rightInset = frame.right - hitArea.right;
    const bottomInset = frame.bottom - hitArea.bottom;
    if (document.querySelector(".statusbar") || reclaimed < 27 ||
      overlap > 1 || Math.abs(rightInset) > 2 || Math.abs(bottomInset) > 2) {
      throw new Error(`Unexpected hidden status bar layout. Reclaimed ${reclaimed}px, action overlap ${overlap}px, resize insets ${rightInset}px and ${bottomInset}px.`);
    }
    apply(true);
    await waitFor("the restored status bar and resize marker", () => document.querySelector(".statusbar > .window-resize-marker"));
  }
  async function revealMainMenu() {
    const bar = await waitFor("the main menu", () => document.querySelector(".topbar .main-menu"));
    if (bar.hidden) {
      const pane = await waitFor("the left file pane", () => document.getElementById("left-files"));
      pane.focus();
      pane.dispatchEvent(new KeyboardEvent("keydown", { key: "F9", bubbles: true, cancelable: true }));
      await waitFor("the main menu to become visible", () => !bar.hidden);
    }
    return bar;
  }
  async function checkHeaderMenus() {
    const bar = await waitFor("the main menu", () => document.querySelector(".topbar .main-menu"));
    if (!bar.hidden) throw new Error("The installed app did not restore the saved hidden main menu.");
    for (const side of ["Right", "Left"]) {
      await revealMainMenu();
      const control = [...bar.querySelectorAll("[data-menu-group]")].find((button) => button.textContent === side);
      control.click();
      await waitFor(`the ${side} menu to open`, () => control.getAttribute("aria-expanded") === "true");
      if (side === "Right") {
        bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
      } else {
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      }
      await waitFor(`the ${side} menu to close`, () => bar.hidden && control.getAttribute("aria-expanded") === "false");
    }
  }
  function checkWebviewContextMenu(target) {
    for (const button of [2, 0]) {
      if (target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button }))) {
        throw new Error(`The WebView context menu was not suppressed on ${target.localName} (button ${button}).`);
      }
    }
  }
  async function checkPanelModes() {
    const pane = await waitFor("the left file pane", () => document.querySelector('#left-files[aria-busy="false"]'));
    const panel = pane.closest(".pane");
    const right = document.getElementById("right-pane");
    const originalRight = right.dataset.panelMode;
    const key = (type, key, code, ctrlKey) => pane.dispatchEvent(new KeyboardEvent(type, {
      key, code, ctrlKey, bubbles: true, cancelable: true,
    }));
    const chord = (side, digit) => {
      key("keydown", "Control", `Control${side}`, true);
      key("keydown", String(digit), `Digit${digit}`, true);
      key("keyup", "Control", `Control${side}`, false);
    };
    pane.focus();
    for (const [digit, id] of [[1, "brief"], [2, "medium"], [3, "full"], [4, "wide"], [8, "owners"], [9, "links"], [0, "alternativeFull"]]) {
      chord("Left", digit);
      await waitFor(`the ${id} panel mode`, () => panel.dataset.panelMode === id);
      if (right.dataset.panelMode !== originalRight) throw new Error("A panel mode changed both panes.");
      if (digit === 1 || digit === 2) {
        const columnHeaders = panel.querySelectorAll(".file-column-group");
        if (columnHeaders.length !== (digit === 1 ? 3 : 2)) throw new Error("The grouped mode showed the wrong number of headings.");
      }
    }
    for (let digit = 0; digit < 10; digit++) {
      chord("Right", digit);
      await waitFor(`bookmark group ${digit}`, () =>
        document.querySelector(".statusbar")?.textContent.includes(`No folder shortcuts in group ${digit}.`));
      if (panel.dataset.panelMode !== "alternativeFull") throw new Error("A bookmark shortcut changed the panel mode.");
    }
    chord("Left", 3);
    await waitFor("the restored Full panel mode", () => panel.dataset.panelMode === "full");
  }
  async function checkFileSort() {
    const pane = await waitFor("the file pane for sorting", () => document.querySelector('#left-files[aria-busy="false"]'));
    const send = (target, key, modifiers = {}) => target.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...modifiers,
    }));
    pane.focus();
    send(pane, "F12", { ctrlKey: true });
    const popup = await waitFor("the Sort by menu", () => document.querySelector(".sort-menu"));
    const expectedModes = [
      "name", "baseName", "extension", "modified", "size", "unsorted", "created", "accessed", "changed",
      "description", "owner", "allocated", "hardLinks", "streamCount", "streamSize", "git",
    ];
    const modes = Array.from(popup.querySelectorAll("[data-sort-mode]"), entry => entry.dataset.sortMode);
    if (modes.length !== expectedModes.length || modes.some((mode, index) => mode !== expectedModes[index])) {
      throw new Error("Unexpected Sort by menu order: " + modes.join(", "));
    }
    const current = popup.querySelector('button[data-sort-mode="name"]');
    if (current.getAttribute("aria-checked") !== "true") throw new Error("Name was not the initial selection.");
    send(current, "-");
    await waitFor("descending file name order", () => current.getAttribute("aria-label").includes("Descending"));
    send(current, "+");
    await waitFor("ascending file name order", () => current.getAttribute("aria-label").includes("Ascending"));
    popup.closest("dialog").querySelector('button[aria-label="Close dialog"]').click();
    await waitFor("focus back in the file pane", () => !document.querySelector(".sort-menu") && document.activeElement === pane);
  }
  async function checkDocumentMode() {
    const fileName = "document-mode-fixture.txt";
    const key = (target, key, modifiers = {}) => target.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...modifiers,
    }));
    const pane = await waitFor("the left file pane", () => document.querySelector('#left-files[aria-busy="false"]'));
    const address = await waitFor("the editable left path", () => {
      const field = document.querySelector("input#left-address");
      if (field) return field;
      document.querySelector('#left-path .address-breadcrumbs[data-editable="true"]')?.click();
      return null;
    });
    checkWebviewContextMenu(address);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(address, fixtureDirectory);
    address.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(requestAnimationFrame);
    key(address, "Enter");
    const row = await waitFor("the document mode fixture", () => pane.querySelector(`[role="option"][data-tooltip="${fileName}"]`));
    row.click();
    await waitFor("the selected document mode fixture", () => row.dataset.current === "true" && document.activeElement === pane);
    key(pane, "F3");
    const mode = (editing, text = "Document mode fixture", recordPhase = true) => waitFor(editing ? "the same file in Editor" : "the same file in Viewer", () => {
      const view = document.querySelector(`.text-window[data-editing="${editing}"][aria-label="${fileName}"]:not([hidden])`);
      return view?.querySelector(".cm-content")?.textContent === text && view;
    }, { recordPhase });
    const tab = (view) => view.closest("[data-document-id]");
    const tabs = () => document.querySelectorAll(".document-tab-surface[data-document-id]").length;
    const firstViewer = await mode(false);
    const initialTab = tab(firstViewer);
    const initialCount = tabs();
    key(firstViewer, "F6");
    const firstEditor = await mode(true);
    if (!initialTab || tab(firstEditor) !== initialTab || tabs() !== initialCount) throw new Error("F6 moved the document out of its tab.");
    key(firstEditor, "F6");
    const readOnly = await mode(false);
    if (tab(readOnly) !== initialTab || tabs() !== initialCount) throw new Error("F6 moved the document while switching back to Viewer.");
    key(readOnly, "F10");
    await waitFor("the file pane after closing the switched tab", () => document.activeElement === pane && !initialTab.isConnected);

    key(pane, "F3");
    const independentViewer = tab(await mode(false));
    const files = [...document.querySelectorAll(".document-bar button")].find((button) => button.textContent.trim() === "Files");
    files.click();
    await waitFor("the file pane before opening a separate Editor", () => document.activeElement === pane);
    key(pane, "F4");
    const editor = await mode(true);
    const editorTab = tab(editor);
    const twoTabs = tabs();
    if (independentViewer === editorTab || !independentViewer?.isConnected || twoTabs !== initialCount + 1) {
      throw new Error("The fixture did not open separate Viewer and Editor tabs.");
    }
    key(editor, "F6");
    const switched = await mode(false);
    if (tab(switched) !== editorTab || !independentViewer.isConnected || tabs() !== twoTabs) {
      throw new Error("F6 activated the independent Viewer or added another tab.");
    }
    key(switched, "F6");
    if (tab(await mode(true)) !== editorTab || tabs() !== twoTabs) throw new Error("F6 moved the Editor out of its tab.");
    const documentButton = (label) => document.querySelector(`.document-bar button[aria-label="${label} ${fileName}"]`);
    documentButton("View").click();
    await mode(false);
    await record("an in-place document update");
    await mode(false, "Edited in place", false);
    documentButton("Edit").click();
    await mode(true);
    const changeDialog = () => [...document.querySelectorAll("dialog[open]")]
      .find((dialog) => document.getElementById(dialog.getAttribute("aria-labelledby"))?.textContent === "File changed on disk");
    const inPlace = await waitFor("the clean Editor external-change prompt", changeDialog);
    const reload = (dialog) => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Reload from disk");
    reload(inPlace).click();
    await mode(true, "Edited in place");
    await record("a replaced document");
    const replaced = await waitFor("the Editor prompt for a replaced file", changeDialog, { recordPhase: false });
    reload(replaced).click();
    key(await mode(true, "Replaced file"), "F10");
    await waitFor("return to the file pane after closing Editor", () => document.activeElement === pane);
    const retainedViewer = await waitFor("the retained Viewer tab", () => documentButton("View"));
    retainedViewer.click();
    key(await mode(false, "Replaced file"), "F10");
    await waitFor("return to the file pane", () => document.activeElement === pane);
    key(pane, "F6");
    const rename = await waitFor("the unchanged file pane F6 shortcut", () => [...document.querySelectorAll("dialog[open]")]
      .find((dialog) => document.getElementById(dialog.getAttribute("aria-labelledby"))?.textContent === "Rename or move"));
    checkWebviewContextMenu(rename);
    rename.querySelector('button[aria-label="Close dialog"]').click();
    await waitFor("the rename dialog to close", () => !rename.open);
  }
  function checkAlertColors() {
    const root = document.documentElement;
    const theme = root.getAttribute("data-theme");
    const ordinary = document.createElement("dialog");
    ordinary.className = "dialog";
    ordinary.setAttribute("open", "");
    ordinary.innerHTML = '<header class="dialog-heading"></header><div class="dialog-body"></div><footer class="dialog-footer"><button>Cancel</button><button class="primary">Copy</button></footer>';
    const alert = ordinary.cloneNode(true);
    alert.dataset.tone = "warning";
    alert.querySelector(".primary").className = "alert-confirm";
    document.body.append(ordinary, alert);
    try {
      for (const mode of ["light", "dark", "classic-blue"]) {
        root.dataset.theme = mode;
        const surfaces = (dialog) => [dialog, ...dialog.querySelectorAll(".dialog-heading, .dialog-footer, button:first-child")]
          .map((element) => getComputedStyle(element).backgroundColor);
        const action = getComputedStyle(alert.querySelector(".alert-confirm"));
        if (JSON.stringify(surfaces(alert)) !== JSON.stringify(surfaces(ordinary)) ||
            action.backgroundColor !== "rgb(163, 35, 55)" || action.color !== "rgb(255, 255, 255)") {
          throw new Error(`The ${mode} alert did not use standard surfaces and a red confirmation button.`);
        }
      }
    } finally {
      ordinary.remove();
      alert.remove();
      if (theme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", theme);
    }
  }
  const currentDialog = (title) => [...document.querySelectorAll("dialog[open]")]
    .find((dialog) => dialog.querySelector("h2")?.textContent === title);
  const dialogButton = (dialog, label) => [...dialog.querySelectorAll("button")].find((button) => button.textContent.trim() === label);
  function verifyNotes(dialog, expectedVersion, notes, history = []) {
    const expected = [{ version: expectedVersion, highlights: notes ?? [] }, ...history].map((release) => ({
      version: release.version,
      highlights: release.highlights,
      link: `https://github.com/agrynco/dirlume/releases/tag/v${release.version}`,
    }));
    const actual = [...dialog.querySelectorAll(".release-note-version")].map((section) => ({
      version: section.querySelector("h3")?.textContent,
      highlights: [...section.querySelectorAll("li")].map((line) => line.textContent),
      link: section.querySelector("a")?.href,
    }));
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`Wrong release notes in ${dialog.querySelector("h2")?.textContent}: ${JSON.stringify(actual)}. Expected ${JSON.stringify(expected)}.`);
    }
  }
  async function openMenuItem(group, label) {
    const bar = await revealMainMenu();
    const item = await waitFor(label, () => {
      const groupButton = [...bar.querySelectorAll("[data-menu-group]")].find((button) => button.textContent === group);
      if (groupButton?.getAttribute("aria-expanded") === "false") groupButton.click();
      return [...bar.querySelectorAll("[data-menu-item]")].find((button) => button.textContent === label);
    });
    item.click();
  }
  async function closeDialog(dialog, label = "Close") {
    dialogButton(dialog, label).click();
    await waitFor("dismissal of the release dialog", () => !dialog.open);
  }
  async function confirmInstalledHighlights() {
    const first = await waitFor("offline What's new after upgrading", () => currentDialog("What's new"));
    verifyNotes(first, version, highlights, previousHighlights);
    await closeDialog(first);
    if ((await invoke("installed_release")).showOnStartup) throw new Error("What's new was not acknowledged.");
  }
  async function reopenHighlights(expectedVersion, notes, history) {
    await openMenuItem("Help", "What's new");
    const reopened = await waitFor("What's new from Help", () => currentDialog("What's new"));
    verifyNotes(reopened, expectedVersion, notes, history);
    await closeDialog(reopened);
  }
  try {
    if (offlineLaunch) {
      await confirmInstalledHighlights();
      await report(null);
      return;
    }
    if (restartCheck) {
      await waitFor("the restarted file panes", () => document.querySelector("#left-pane"));
      const release = await invoke("installed_release");
      if (release.showOnStartup || currentDialog("What's new")) throw new Error("What's new repeated on restart.");
      await reopenHighlights(version, highlights, previousHighlights);
      await report(null);
      return;
    }
    if (debian) {
      if (upgraded) {
        await confirmInstalledHighlights();
      } else {
        const offer = await waitFor("the Debian download offer", () => currentDialog("Update available"));
        verifyNotes(offer, version, highlights, previousHighlights);
        if (!dialogButton(offer, "Download Debian package") || !offer.querySelector("code")?.textContent.startsWith("sudo apt install ./")) {
          throw new Error("The Debian update lost its download action or installation command.");
        }
        await closeDialog(offer, "Later");
      }
      await report(null);
      return;
    }
    if (upgraded) {
      await confirmInstalledHighlights();
      await reopenHighlights(version, highlights, previousHighlights);
      await waitFor("the saved pane font size", () => document.querySelector("#left-pane")?.style.getPropertyValue("--view-font-size") === "23px");
      await waitFor("the migrated menu position", () => document.querySelector('.topbar[data-menu-position="right"]') &&
        JSON.parse(localStorage.getItem(preferenceKey) ?? "{}").mainMenuAlignment === "right");
      await record("the main window in its normal size");
      await invoke("updater_fixture_normal_window");
      const resize = await waitFor("the main window resize marker", () => document.querySelector(".statusbar > .window-resize-marker"));
      const marker = resize.getBoundingClientRect();
      const status = resize.parentElement.getBoundingClientRect();
      if (resize.tabIndex >= 0 || resize.getAttribute("aria-hidden") !== "true" ||
        Math.abs(status.right - marker.right) > 2 || Math.abs(status.bottom - marker.bottom) > 2) {
        throw new Error("The main window resize marker was not decorative and flush with the status bar.");
      }
      await checkOptionalStatusBar();
      const refresh = await waitFor("the pane refresh control", () => document.querySelector('#left-pane button[aria-label="Refresh folder"]:enabled'));
      await checkTooltip(refresh, "Refresh folder");
      const locations = document.querySelector("#left-pane .location-trigger");
      locations.click();
      let previousPage;
      const netbox = await waitFor("the NetBox location shortcut", () => {
        const picker = document.querySelector("#left-pane .location-popup");
        const shortcut = picker?.querySelector('button[data-tooltip-shortcut="2"][data-tooltip-action="NetBox"]');
        if (shortcut) return shortcut;
        const page = picker?.querySelector(".source-pages [aria-live]")?.textContent;
        const next = picker?.querySelector('.source-pages button[aria-label="Next page"]:enabled');
        if (next && page && page !== previousPage) {
          previousPage = page;
          next.click();
        }
      });
      await checkTooltip(netbox);
      locations.click();
      await checkHeaderMenus();
      await record("the release WebView context menu policy");
      checkWebviewContextMenu(document.querySelector("#left-pane .navigation"));
      await checkPanelModes();
      await checkFileSort();
      if (fixtureDirectory) await checkDocumentMode();
      await record("the independent Options window");
      document.querySelector('.topbar button[aria-label="Options"]').click();
      await invoke("updater_fixture_options_window");
      await openMenuItem("Help", "Check for updates");
      await waitFor("the up-to-date message", () => [...document.querySelectorAll("dialog[open] p")].some((text) => text.textContent === "Dirlume is up to date."));
      await record("the shared alert colors");
      checkAlertColors();
      if (checkClipboard) await verifyClipboard();
      if (checkScreenColor) {
        await record("the external screen color");
        const color = await invoke("pick_screen_color");
        const channels = color?.match(/[a-f\d]{2}/g)?.map((channel) => parseInt(channel, 16));
        if (channels?.length !== 3 || channels.some((channel, index) => Math.abs(channel - [36, 89, 120][index]) > 1)) {
          throw new Error(`The external screen color did not match the fixture. Received ${color}.`);
        }
        await record("the native screen color cancellation");
        if (await invoke("pick_screen_color") !== null) throw new Error("Escape did not cancel screen sampling.");
      }
      await report(null);
      return;
    }
    const portableFailure = "The portable update failed. Your previous copy and settings are still available.";
    const offer = await waitFor("the install or rollback screen", () => {
      if (replacementFailure && document.querySelector(".statusbar [role=alert]")?.textContent === portableFailure) return portableFailure;
      return currentDialog("Update available");
    });
    if (offer === portableFailure) {
      if ((await invoke("installed_release")).showOnStartup) throw new Error("A rollback queued What's new.");
      if (JSON.parse(localStorage.getItem(preferenceKey) ?? "{}").viewFontSizes?.left !== 23) throw new Error("The portable rollback lost preferences.");
      await report(null);
      return;
    }
    verifyNotes(offer, version, highlights, previousHighlights);
    await closeDialog(offer, "Later");
    const installed = await invoke("installed_release");
    await reopenHighlights(installed.version, installed.highlights);
    await openMenuItem("Help", "Check for updates");
    const manualOffer = await waitFor("the manual update offer", () => currentDialog("Update available"));
    verifyNotes(manualOffer, version, highlights, previousHighlights);
    const install = dialogButton(manualOffer, "Install and restart");
    const preferences = JSON.parse(localStorage.getItem(preferenceKey) ?? "{}");
    preferences.viewFontSizes = { ...preferences.viewFontSizes, left: 23 };
    preferences.showMainMenu = false;
    delete preferences.mainMenuAlignment;
    preferences.menuPosition = "right";
    if (/Windows/.test(navigator.userAgent)) {
      await invoke("save_windows_preferences", { preferences, onlyIfMissing: false });
    }
    localStorage.setItem(preferenceKey, JSON.stringify(preferences));
    if (portable) {
      window.dispatchEvent(new StorageEvent("storage", { key: preferenceKey }));
      await waitFor("the portable pane font size before installation", () => document.querySelector("#left-pane")?.style.getPropertyValue("--view-font-size") === "23px");
    }
    // The signed candidate restarts the app. A rejected candidate leaves the old version running.
    await record(reject ? "the signature rejection message" : "the update installation and restart");
    install.click();
    const error = await waitFor("the installation error",
      () => document.querySelector(".statusbar [role=alert]")?.textContent, { recordPhase: false });
    await report(reject && error === "Could not download, verify, or install the update. Try again." ? null : error);
  } catch (error) {
    await report(String(error));
  }
}
