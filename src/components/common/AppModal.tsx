import { Modal, type ModalProps } from "@mantine/core";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { isPlainEscape } from "@/utils/keyboardOwnership";
import { useDialogFocusReturn } from "./useDialogFocusReturn";

type AppModalProps = Omit<
  ModalProps,
  "closeButtonProps" | "closeOnClickOutside" | "closeOnEscape" | "returnFocus"
> & {
  pending?: boolean;
};

type EscapeStackEntry = {
  token: symbol;
  openSeq: number;
};

/**
 * Every currently open `AppModal` instance (pending or dismissible), ordered by the render-time
 * `openSeq` recorded when `opened` became true. Parent renders before child, so a parent and child
 * opening in the same commit still order the child on top; a later root-level modal gets a higher
 * `openSeq` and sits above earlier nested modals.
 */
const openEscapeStack: EscapeStackEntry[] = [];
let nextOpenSeq = 1;

function isTopmostEscapeModal(token: symbol): boolean {
  let top: EscapeStackEntry | undefined;
  for (const entry of openEscapeStack) {
    if (!top || entry.openSeq > top.openSeq) {
      top = entry;
    }
  }
  return top?.token === token;
}

/**
 * True when the key press belongs to an open list, calendar or menu: the element it is aimed at
 * carries Mantine's marker. A list without entries counts as open for Mantine although
 * nothing is on screen, so a list named by `aria-controls` must also be shown.
 */
function isOwnedByInnerLayer(event: KeyboardEvent): boolean {
  const { target } = event;
  if (
    !(target instanceof Element) ||
    target.getAttribute("data-mantine-stop-propagation") !== "true"
  ) {
    return false;
  }
  const listId = target.getAttribute("aria-controls");
  if (listId === null) {
    return true;
  }
  const list = target.ownerDocument.getElementById(listId);
  return list !== null && list.getClientRects().length > 0;
}

/**
 * Shared dialog contract: every close button is named, pending work cannot be dismissed, and
 * Escape acts only on the topmost open modal in the window bubble phase (doing nothing if the
 * topmost modal is pending so modals beneath are never dismissed). On closing, the focus goes back
 * to where it was before (`useDialogFocusReturn`, in place of Mantine's own return).
 */
export function AppModal({ pending = false, ...props }: AppModalProps) {
  const { t } = useTranslation();
  const { opened, onClose } = props;
  const focusReturnRef = useDialogFocusReturn(opened);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const openSeqRef = useRef<number | null>(null);
  if (opened) {
    if (openSeqRef.current === null) {
      openSeqRef.current = nextOpenSeq++;
    }
  } else {
    openSeqRef.current = null;
  }

  useEffect(() => {
    if (!opened) {
      return;
    }
    const token = Symbol("AppModal");
    const openSeq = openSeqRef.current ?? nextOpenSeq++;
    openEscapeStack.push({ token, openSeq });
    // Asked in the capture phase: by the bubble phase React has closed the list and removed its
    // marker. Remembering the event itself leaves nothing stale for the next key press.
    let innerLayerEvent: KeyboardEvent | null = null;
    const handleKeyDownCapture = (event: KeyboardEvent) => {
      innerLayerEvent = isPlainEscape(event) && isOwnedByInnerLayer(event) ? event : null;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopmostEscapeModal(token)) {
        return;
      }
      if (!isPlainEscape(event) || event.defaultPrevented) {
        return;
      }
      if (event === innerLayerEvent) {
        return;
      }
      event.preventDefault();
      if (pendingRef.current) {
        return;
      }
      onCloseRef.current();
    };
    window.addEventListener("keydown", handleKeyDownCapture, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      window.removeEventListener("keydown", handleKeyDown);
      const index = openEscapeStack.findIndex((entry) => entry.token === token);
      if (index >= 0) {
        openEscapeStack.splice(index, 1);
      }
    };
  }, [opened]);

  return (
    <Modal
      {...props}
      ref={focusReturnRef}
      returnFocus={false}
      withCloseButton={pending ? false : props.withCloseButton}
      closeButtonProps={{ "aria-label": t("Common.Close", { defaultValue: "Close dialog" }) }}
      closeOnClickOutside={!pending}
      closeOnEscape={false}
    />
  );
}

export default AppModal;
