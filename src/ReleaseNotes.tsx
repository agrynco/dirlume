import { api, describeError, type ReleaseHighlights } from "./api";
import { t } from "./i18n";

export function ReleaseNotes({ release, onError }: {
  release: ReleaseHighlights & { previousHighlights?: ReleaseHighlights[] }; onError: (error: string) => void;
}) {
  return <section className="release-notes" aria-label={t("Release highlights")}>
    {[release, ...(release.previousHighlights ?? [])].map(({ version, highlights }) => {
      const url = `https://github.com/agrynco/dirlume/releases/tag/v${encodeURIComponent(version)}`;
      return <section className="release-note-version" aria-label={version} key={version}>
        <h3>{version}</h3>
        {highlights.length > 0 && <ul>{highlights.map((highlight, index) => <li key={index}>{highlight}</li>)}</ul>}
        <a href={url} onClick={(event) => {
          event.preventDefault();
          void api.openWebLink(url).catch((error: unknown) => onError(describeError(error)));
        }} onAuxClick={(event) => event.preventDefault()}>{t("Full release notes for {0}", version)}</a>
      </section>;
    })}
  </section>;
}
