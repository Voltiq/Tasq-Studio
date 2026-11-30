import { useRef, useState } from "react";
import { CircleX } from "lucide-react";
import { t } from "../lib/i18n";
import { displayName } from "../lib/processes";
import type { Proc } from "../lib/types";
import { tx } from "../lib/tx";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { SectionMessage } from "./ui/Feedback";

export interface EndRequest {
  proc: Proc;
  /** The processes ending: the app group (grouped view) or just the one. */
  members: Proc[];
  tree: boolean;
  /** Processes in the tree, or in the group. */
  count: number;
}

/** "End Google Chrome?": what ends, and what's lost. A protected Windows process gets a stronger warning. */
export function EndDialog({ request, onConfirm, onClose }: { request: EndRequest; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const p = request.proc;
  const name = displayName(p);
  const critical = request.members.some((m) => m.critical);
  return (
    <Modal
      title={request.tree ? t("End {0} and everything it started?", name) : t("End {0}?", name)}
      role="alertdialog"
      onClose={onClose}
      initialFocus={critical ? cancelRef : confirmRef}
      footer={
        <>
          <Button ref={cancelRef} appearance="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            ref={confirmRef}
            appearance="danger"
            iconBefore={CircleX}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm();
            }}
          >
            {request.tree ? t("End process tree") : t("End task")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">
        {request.tree
          ? request.count > 1
            ? tx("{0} and the {1} processes it started will end straight away.", <b>{name}</b>, request.count - 1)
            : tx("{0} will end straight away.", <b>{name}</b>)
          : request.members.length > 1
            ? tx("All {1} processes of {0} will end straight away.", <b>{name}</b>, request.members.length)
            : tx("{0} will end straight away.", <b>{name}</b>)}{" "}
        {t("Anything not saved in it will be lost.")}
      </p>
      <p className="path-text dialog-path">
        {p.path || p.name} · PID {p.pid}
      </p>
      {critical && (
        <SectionMessage appearance="danger" title={t("This is part of Windows")}>
          {t("Ending it can make Windows stop working or restart at once. Only go on if you know what it does.")}
        </SectionMessage>
      )}
    </Modal>
  );
}
