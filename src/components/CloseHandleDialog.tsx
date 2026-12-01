import { useRef, useState } from "react";
import { Unlink } from "lucide-react";
import * as api from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { tx } from "../lib/tx";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { SectionMessage } from "./ui/Feedback";

/** One handle to close, as the list showed it. */
export interface CloseHandleRequest {
  pid: number;
  started: number;
  /** The app's name, for the warning. */
  app: string;
  value: number;
  kind: string;
  name: string;
}

const hex = (n: number) => `0x${n.toString(16).toUpperCase()}`;

/**
 * "Close this handle?": pulls one file, key or object out from under an app,
 * for when a file stays locked. Cancel is the default; the app isn't told.
 */
export function CloseHandleDialog({
  request,
  onClose,
  onDone,
}: {
  request: CloseHandleRequest;
  onClose: () => void;
  /** After an attempt, closed or not: the list should be read again. */
  onDone: (closed: boolean) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const r = request;

  async function close() {
    setBusy(true);
    try {
      await api.closeHandle(r.pid, r.started, r.value, r.kind, r.name);
      toast({
        kind: "success",
        title: t("Handle closed"),
        description:
          r.kind === "File"
            ? t("{0} no longer holds it open.", r.app)
            : undefined,
      });
      onDone(true);
    } catch (e) {
      toast({
        kind: "error",
        title: t("Couldn't close the handle"),
        description: api.errorText(e),
      });
      onDone(false);
    }
  }

  return (
    <Modal
      title={t("Close this handle?")}
      role="alertdialog"
      onClose={onClose}
      initialFocus={cancelRef}
      footer={
        <>
          <Button ref={cancelRef} appearance="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            appearance="danger"
            iconBefore={Unlink}
            loading={busy}
            onClick={() => void close()}
          >
            {t("Close handle")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">
        {tx(
          "{0} isn't told, and still thinks it has this open. The next time it uses it, it may show an error, lose unsaved work or stop working.",
          <b>{r.app}</b>,
        )}
      </p>
      <p className="path-text dialog-path">
        {r.kind} · {r.name} · {t("Handle {0}", hex(r.value))} · PID {r.pid}
      </p>
      <SectionMessage appearance="warning" title={t("Ending the app is safer")}>
        {t(
          "Close a handle only when you can't close the app, such as when a file stays locked after you're done with it.",
        )}
      </SectionMessage>
    </Modal>
  );
}
