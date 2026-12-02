import { emitTo } from "@tauri-apps/api/event";
import { Copy, Eye } from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import { describeError, type ExtensionPlace } from "./api";
import { Button } from "./Button";
import { t } from "./i18n";
import { bindingMatches, eventShortcut, showShortcut, type Bindings } from "./preferences";

export type ExtensionWindowData = {
  place: ExtensionPlace;
  view: { title: string; fields: { label: string; value: string }[]; links: { label: string; reference: string }[]; text: string | null; markdown: boolean };
};

export type ExtensionLinkAction = { action: "view" | "copy"; place: ExtensionPlace; reference: string };

export function ExtensionViewerWindow({ data: { place, view }, shortcuts }: { data: ExtensionWindowData; shortcuts: Bindings }) {
  const [error, setError] = useState("");
  function openLink(reference: string, action: ExtensionLinkAction["action"]) {
    setError("");
    void emitTo("main", "dirlume:extension-link", { action, place, reference } satisfies ExtensionLinkAction).catch((failure: unknown) => {
      setError(describeError(failure));
    });
  }
  return <main className="extension-view-window dialog-body" data-help-topic="extensions" data-extension-plugin={place.plugin} data-extension-help={place.help}>
    <h1>{view.title}</h1>
    {!!view.fields.length && <dl className="extension-view-fields">
      {view.fields.map(({ label, value }, index) => <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {view.text && (view.markdown ? <Markdown skipHtml allowedElements={["p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "code", "pre", "em", "strong", "hr"]}
      unwrapDisallowed>{view.text}</Markdown> : <div className="extension-view-text">{view.text}</div>)}
    {!!view.links.length && <ul className="extension-view-links">
      {view.links.map(({ label, reference }, index) => <li key={index} onKeyDown={(event) => {
        const shortcut = eventShortcut(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.repeat) return;
        const action = bindingMatches(shortcuts.view, shortcut) ? "view" : bindingMatches(shortcuts.copy, shortcut) ? "copy" : undefined;
        if (!action) return;
        event.preventDefault();
        openLink(reference, action);
      }}>
        <span>{label}</span>
        <Button type="button" aria-label={t("View {0}", label)} shortcut={showShortcut(shortcuts.view[0])}
          onClick={() => openLink(reference, "view")}><Eye aria-hidden="true" />{t("View")}</Button>
        <Button type="button" aria-label={t("Copy {0}", label)} shortcut={showShortcut(shortcuts.copy[0])}
          onClick={() => openLink(reference, "copy")}><Copy aria-hidden="true" />{t("Copy")}</Button>
      </li>)}
    </ul>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </main>;
}
