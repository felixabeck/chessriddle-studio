import { Button, Checkbox, Group } from "@mantine/core";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { practiceCoachFeedbackAlwaysAtom } from "@/state/atoms";
import { personalCoachOnAtom } from "@/state/coachAvailability";
import { useOwnerTab } from "@/state/tabScope";
import { requestBoardPracticeFeedback } from "@/utils/coach/practiceFeedback";

/**
 * "Feedback from the Coach" under a finished Practice session's summary (f-20261212-03): one click
 * sends the stored session to the board's Coach, and the setting beside it lets the Coach start
 * on its own after every finite session. Shown only while the personal Coach is on.
 */
export function PracticeFeedbackOffer({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const store = useContext(TreeStateContext)!;
  const [tab] = useOwnerTab();
  const personalCoachOn = useAtomValue(personalCoachOnAtom);
  const [always, setAlways] = useAtom(practiceCoachFeedbackAlwaysAtom);
  if (!personalCoachOn || !tab) return null;
  return (
    <Group gap="sm" wrap="wrap" data-practice-coach-feedback>
      <Button
        size="xs"
        variant="light"
        onClick={() => {
          const state = store.getState();
          requestBoardPracticeFeedback(atoms, tab.value, sessionId, {
            documentId: state.documentId,
            fen: state.currentNode().fen,
          });
        }}
      >
        {t("Board.Practice.CoachFeedback")}
      </Button>
      <Checkbox
        size="xs"
        checked={always}
        onChange={(event) => setAlways(event.currentTarget.checked)}
        label={t("Board.Practice.CoachFeedbackAlways")}
      />
    </Group>
  );
}
