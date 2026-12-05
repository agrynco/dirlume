import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
const alpha = { id: "alpha", name: "Computer A", online: true };
const beta = { id: "beta", name: "Computer B", online: true };
const remember = { id: "old", name: "Saved workstation", online: false };
const empty = { attempt: null, notice: null, writable: false, discovering: true, discoveryEnabled: true, storageRestoreRequired: false, storageError: null };
const states = new Map([
  ["options", { ...empty, discovering: false, discoveryEnabled: false, available: [], paired: [] }],
  ["main", { ...empty, available: [alpha], paired: [] }],
]);
let selected;
let statusReads = 0;
let discoveryRequests = 0;
let storageRetries = 0;

async function view(label, width) {
  const page = await browser.newPage({ viewport: { width, height: 560 }, locale: "en-US", colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  await page.exposeFunction("pairingCommand", (command, { peer, id, number } = {}) => {
    const options = states.get("options");
    const main = states.get("main");
    if (command === "lan_pairing_status") {
      if (label === "options") statusReads++;
      return states.get(label);
    }
    if (command === "start_lan_pairing_discovery") {
      discoveryRequests++;
      Object.assign(options, { discoveryEnabled: true, discovering: true });
    }
    if (command === "retry_lan_pairing_storage") {
      storageRetries++;
      if (storageRetries === 1) {
        options.storageError = "Credential access denied.";
        throw new Error(options.storageError);
      }
      Object.assign(options, { ...empty, available: [beta], paired: [remember] });
    }
    if (command === "begin_lan_pairing") {
      assert.equal(peer, beta.id);
      options.attempt = { id: "test", peer: beta.name, incoming: false, number: 57, choices: null, finishing: false };
      main.attempt = { ...options.attempt, peer: alpha.name, incoming: true, number: null, choices: [19, 88, 57, 37] };
    }
    if (command === "answer_lan_pairing") {
      assert.equal(id, "test");
      selected = number;
      assert.equal(number, 57);
      options.available = main.available = [];
      options.paired.push(beta);
      main.paired.push(alpha);
      options.notice = { id, peer: beta.name, incoming: false, error: null };
      main.notice = { id, peer: alpha.name, incoming: true, error: null };
      options.attempt = main.attempt = null;
    }
    if (command === "forget_lan_pairing") options.paired = options.paired.filter((device) => device.id !== peer);
    return null;
  });
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript((label) => {
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    const home = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label }, currentWebview: { label } },
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "computer_name") return label === "options" ? "Computer A" : "Computer B";
        if (command === "locations") return [{ label: "Home", path: home }];
        if (command === "list_directory") return { path: home, parent: null, entries: [], omitted: 0 };
        if (command === "lan_group_status") return { active: false, remembered: false, writable: false, storageError: null };
        if (command === "file_icons" || command === "installed_fonts") return [];
        return window.pairingCommand(command, args);
      },
    };
  }, label);
  await page.goto("http://dirlume.test/", { waitUntil: "domcontentloaded", timeout: 25_000 });
  return page;
}

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
try {
  const sender = await view("options", 860);
  const receiver = await view("main", 375);
  await button(sender, "Computers").click();
  const find = button(sender, "Find nearby computers");
  await find.waitFor();
  await expectStatusPolls();
  assert.equal(discoveryRequests, 0);
  assert.equal(storageRetries, 0);
  await find.click();
  await sender.getByText("No other Dirlume computers found yet.", { exact: true }).waitFor();
  assert.equal(discoveryRequests, 1);

  const denial = "Credential access denied.";
  Object.assign(states.get("options"), { discoveryEnabled: false, discovering: false, storageRestoreRequired: true });
  const restore = button(sender, "Restore saved LAN pairings");
  await restore.waitFor();
  await expectStatusPolls();
  assert.equal(storageRetries, 0);
  await restore.press("Enter");
  const retry = button(sender, "Retry LAN pairing access");
  await sender.getByRole("alert").filter({ hasText: denial }).waitFor();
  await retry.waitFor();
  await expectStatusPolls();
  assert.equal(storageRetries, 1);
  await retry.click();
  await retry.waitFor({ state: "hidden" });
  assert.equal(storageRetries, 2);

  const nearby = sender.getByRole("list", { name: "Nearby computers", exact: true });
  await nearby.getByText(beta.name, { exact: true }).waitFor();
  assert.equal(await nearby.getByText(alpha.name, { exact: true }).count(), 0);
  await sender.getByRole("list", { name: "Paired computers", exact: true }).getByText("Offline", { exact: true }).waitFor();
  await button(nearby, "Connect to Computer B").click();
  const outgoing = sender.getByRole("dialog", { name: "Pair with a computer", exact: true });
  await outgoing.getByText("57", { exact: true }).waitFor();
  assert.equal(await outgoing.locator("input").count(), 0);

  const incoming = receiver.getByRole("dialog", { name: "Incoming LAN pairing", exact: true });
  await incoming.getByText(alpha.name, { exact: true }).waitFor();
  assert.equal(await receiver.getByRole("dialog", { name: "Options", exact: true }).count(), 0);
  assert.ok(await button(incoming, "Cancel").evaluate((element) => element === document.activeElement));
  const choices = incoming.getByRole("group", { name: "Matching number", exact: true });
  assert.deepEqual(await choices.getByRole("button").allTextContents(), ["19", "88", "57", "37"]);
  assert.ok(await incoming.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
  await button(choices, "19").focus();
  await receiver.keyboard.press("ArrowRight");
  await receiver.keyboard.press("ArrowRight");
  await receiver.keyboard.press("Enter");
  await receiver.getByRole("dialog", { name: "Computers paired", exact: true }).waitFor();
  assert.equal(selected, 57);
  await outgoing.waitFor({ state: "hidden" });
  await sender.getByText("Computer B is now available under Dirlume LAN.", { exact: true }).waitFor();
  await button(sender, "Forget Computer B").click();
  const forget = sender.getByRole("dialog", { name: "Forget computer", exact: true });
  await forget.getByText("Revoke file access for Computer B and remove the saved pairing?", { exact: true }).waitFor();
  await button(forget, "Forget computer").click();
  await button(sender, "Forget Computer B").waitFor({ state: "detached" });
  console.log("Verified idle LAN polling, explicit discovery and credential retries, restored peers, number matching, keyboard focus, incoming dialog, and revocation confirmation.");

  async function expectStatusPolls() {
    const deadline = Date.now() + 6_000;
    const expected = statusReads + 3;
    while (statusReads < expected) {
      assert.ok(Date.now() < deadline, "Expected repeated LAN status polls");
      await sender.waitForTimeout(50);
    }
  }
} finally {
  await browser.close();
}
