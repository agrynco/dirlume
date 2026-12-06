import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { t } from "./i18n";
import { Message } from "./Message";

export function UnsavedTextDialog({ name, saving, canSave, onKeepEditing, onDiscard, onSave }: {
  name: string;
  saving: boolean;
  canSave: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return <Dialog title={t("Unsaved changes")} tone="warning" onClose={saving ? undefined : onKeepEditing}
    footer={<>
      <Button type="button" data-initial-focus disabled={saving} onClick={onKeepEditing}>{t("Keep editing")}</Button>
      <Button type="button" className="alert-confirm" disabled={saving} onClick={onDiscard}>{t("Discard changes")}</Button>
      <Button type="button" className="primary" disabled={saving || !canSave} onClick={onSave}>
        {t(saving ? "Saving…" : "Save and close")}
      </Button>
    </>}>
    <div className="dialog-body"><p><Message text="What would you like to do with the unsaved changes to {0}?">
      <strong>{name}</strong>
    </Message></p></div>
  </Dialog>;
}
