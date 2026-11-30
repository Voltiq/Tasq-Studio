import { useState } from "react";
import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { COLUMNS, DEFAULT_COLUMNS } from "../lib/columns";
import { t } from "../lib/i18n";
import { Modal } from "./Modal";
import { Button, IconButton } from "./ui/Button";

/** Which columns the process list shows, and in what order. The name always comes first. */
export function ColumnsDialog({ columns, onSave, onClose }: { columns: string[]; onSave: (cols: string[]) => void; onClose: () => void }) {
  // Shown ones in their order, then the rest in their natural order.
  const [order, setOrder] = useState<string[]>(() => [...columns, ...COLUMNS.map((c) => c.id).filter((id) => !columns.includes(id))]);
  const [shown, setShown] = useState<Set<string>>(() => new Set(columns));
  const byId = new Map(COLUMNS.map((c) => [c.id, c]));

  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 1 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };

  return (
    <Modal
      title={t("Columns")}
      onClose={onClose}
      footer={
        <>
          <Button
            appearance="subtle"
            iconBefore={RotateCcw}
            className="footer-start"
            onClick={() => {
              setShown(new Set(DEFAULT_COLUMNS));
              setOrder([...DEFAULT_COLUMNS, ...COLUMNS.map((c) => c.id).filter((id) => !DEFAULT_COLUMNS.includes(id))]);
            }}
          >
            {t("Reset")}
          </Button>
          <Button appearance="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            appearance="primary"
            onClick={() => {
              onSave(order.filter((id) => shown.has(id)));
              onClose();
            }}
          >
            {t("Save")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">{t("Tick the columns to show; the arrows change their order.")}</p>
      <ul className="column-list">
        {order.map((id, i) => {
          const c = byId.get(id)!;
          return (
            <li key={id}>
              <label className="check-row" data-tooltip={c.tooltip}>
                <input
                  type="checkbox"
                  checked={shown.has(id)}
                  disabled={id === "name"}
                  onChange={(e) => {
                    const n = new Set(shown);
                    if (e.target.checked) n.add(id);
                    else n.delete(id);
                    setShown(n);
                  }}
                />
                {c.label}
              </label>
              {id !== "name" && (
                <span className="column-moves">
                  <IconButton icon={ArrowUp} label={t("Move up")} spacing="compact" disabled={i <= 1} onClick={() => move(i, -1)} />
                  <IconButton icon={ArrowDown} label={t("Move down")} spacing="compact" disabled={i === order.length - 1} onClick={() => move(i, 1)} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
