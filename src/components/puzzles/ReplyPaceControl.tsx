import { SegmentedControl } from "@mantine/core";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { REPLY_PACES, replyPaceAtom, type ReplyPace } from "@/state/replyPace";

/** The opponent's reply speed, shared by every trainer that answers a move. */
export default function ReplyPaceControl({ label }: { label?: string }) {
  const { t } = useTranslation();
  const [pace, setPace] = useAtom(replyPaceAtom);
  const labels: Record<ReplyPace, string> = {
    instant: t("Training.Reply.Instant"),
    normal: t("Training.Reply.Normal"),
    slow: t("Training.Reply.Slow"),
  };
  return (
    <SegmentedControl
      fullWidth
      aria-label={label}
      value={pace}
      onChange={(value) => setPace(value as ReplyPace)}
      data={REPLY_PACES.map((value) => ({ value, label: labels[value] }))}
    />
  );
}
