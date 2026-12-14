export async function pasteTerminal(input, text) {
  await input.focus();
  await input.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

export async function installTerminalOutputFixture(page) {
  await page.addInitScript(() => {
    const sshSessions = new Map();
    window.terminalOutputFixture = {
      open({ id, ssh }, output) {
        if (!ssh) return (message) => output.onmessage(message);
        const session = { packets: [], pending: null };
        sshSessions.set(id, session);
        return (message) => {
          if (sshSessions.get(id) !== session) return;
          const pending = session.pending;
          session.pending = null;
          if (pending) pending(message);
          else session.packets.push(message);
        };
      },
      read(id) {
        const session = sshSessions.get(id);
        if (!session) return { event: "disconnected" };
        if (session.pending) throw new Error("Unexpected concurrent SSH terminal read.");
        return session.packets.shift() ?? new Promise((resolve) => { session.pending = resolve; });
      },
      close(id) {
        const session = sshSessions.get(id);
        sshSessions.delete(id);
        session?.pending?.({ event: "disconnected" });
        return null;
      },
    };
  });
}

export async function textPoint(terminal, search, { nextRow = false, offset = 3 } = {}) {
  return terminal.evaluate((element, { search, nextRow, offset }) => {
    const rows = Array.from(element.querySelectorAll(".xterm-rows > div"));
    const index = rows.findIndex((row) => row.textContent.replaceAll("\u00a0", " ").includes(search));
    if (index < 0) throw new Error(`Missing terminal row for ${search}. Rows: ${rows.map((row) => row.textContent).join(" | ")}`);
    const row = rows[index + Number(nextRow)];
    let character = (nextRow ? 0 : row.textContent.replaceAll("\u00a0", " ").indexOf(search)) + offset;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (character >= node.length) { character -= node.length; continue; }
      const range = new Range();
      range.setStart(node, character);
      range.setEnd(node, character + 1);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }
    throw new Error(`No terminal character at offset ${offset} for ${search}`);
  }, { search, nextRow, offset });
}
