import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PersonalFeedbackDraft } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import classes from "./AnswerLink.module.css";
import type { HelpTargetActions, HelpTargetEntry } from "./targets";

/**
 * Navigation button for a closed-registry target of the Guide or of a Coach answer.
 * Synchronous throws and rejected `open` promises are reported through `notifyUnlessCancelled`.
 */
export function HelpTargetLink({
  entry,
  actions,
  feedbackDraft,
  onPageOpened,
}: {
  entry: HelpTargetEntry;
  actions: HelpTargetActions;
  feedbackDraft?: PersonalFeedbackDraft | null;
  /** Called when the link has led to a page that a covering Coach would hide. */
  onPageOpened?: () => void;
}) {
  const { t } = useTranslation();

  const handleClick = () => {
    try {
      void Promise.resolve(entry.open(actions, feedbackDraft)).catch((error: unknown) => {
        notifyUnlessCancelled(t("Common.Error"), error);
      });
      if (!entry.keepsCoachOpen) onPageOpened?.();
    } catch (error: unknown) {
      notifyUnlessCancelled(t("Common.Error"), error);
    }
  };

  return (
    <button
      type="button"
      className={classes.link}
      data-testid="help-target-link"
      data-target-id={entry.id}
      onClick={handleClick}
    >
      <span>{entry.label}</span>
      <ArrowUpRight size="0.8em" aria-hidden />
    </button>
  );
}
