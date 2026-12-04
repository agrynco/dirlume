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
