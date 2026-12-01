import { t } from "../lib/i18n";
import { Modal } from "./Modal";
import { Kbd } from "./ui/Feedback";

/** Every keyboard shortcut, on one sheet (F1 or ?). */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const groups: [string, [string, string][]][] = [
    [
      t("Anywhere"),
      [
        ["Ctrl+1 … Ctrl+6", t("Go to a page")],
        ["Ctrl+F", t("Search processes")],
        ["Ctrl+Shift+F", t("Find in processes")],
        ["Ctrl+N", t("Run new task")],
        ["F5", t("Refresh now")],
        ["Ctrl+P", t("Pause or resume refreshing")],
        ["Ctrl+E", t("Export the process list")],
        ["Ctrl+Shift+M", t("Mini mode")],
        ["Ctrl+,", t("Settings")],
        ["F1", t("This list")],
      ],
    ],
    [
      t("In a list"),
      [
        ["↑ ↓ PgUp PgDn Home End", t("Move the selection")],
        ["→ ←", t("Open or close a group")],
        ["Enter", t("Properties")],
        ["Del", t("End task")],
        ["Shift+Del", t("End process tree")],
        ["Shift+F10", t("Menu for the selected row")],
        ["Esc", t("Clear the search")],
      ],
    ],
  ];
  return (
    <Modal title={t("Keyboard shortcuts")} onClose={onClose}>
      {groups.map(([title, rows]) => (
        <section key={title} className="shortcut-group">
          <h3 className="eyebrow">{title}</h3>
          <dl className="facts">
            {rows.map(([keys, what]) => (
              <div key={keys} className="fact">
                <dt>
                  <Kbd>{keys}</Kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Modal>
  );
}
