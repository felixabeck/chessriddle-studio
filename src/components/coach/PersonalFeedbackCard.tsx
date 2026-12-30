import { Button, Collapse, Group, Paper, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useSetAtom } from "jotai";
import { Send } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { outcomeMessage, transportMessage } from "@/components/feedback/feedbackErrors";
import { useOpenFeedback } from "@/components/feedback/openFeedbackContext";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { tauri } from "@/platform/tauri";
import { personalConversationAtom, type PersonalFeedbackMessage } from "@/state/personalCoach";
import { answerPersonalFeedback } from "@/state/personalFeedback";

/**
 * A message to Studio's developer the Coach prepared, under its answer: one click sends exactly
 * the stored text, which the player can read in full before. "Change" opens it in the feedback
 * form, where a picture and an address for a reply can be added. What the player did with it lives
 * on the message, so it holds when the card mounts again and when the conversation is resumed.
 */
export function PersonalFeedbackCard({
  feedback,
  conversationId,
  messageId,
}: {
  feedback: PersonalFeedbackMessage;
  conversationId: string;
  messageId: string;
}) {
  const { t } = useTranslation();
  const openFeedback = useOpenFeedback();
  const setConversation = useSetAtom(personalConversationAtom);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState("");
  const [showsMessage, setShowsMessage] = useState(false);
  const titleId = useId();
  const wholeId = useId();

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const answer = (what: "sent" | "declined") =>
    setConversation((conversation) =>
      answerPersonalFeedback(conversation, conversationId, messageId, what),
    );

  const send = async () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError("");
    // A card the player has left cannot say how it ended.
    const fail = (message: string) => {
      setError(message);
      if (!mountedRef.current) notifications.show({ color: "danger", message });
    };
    try {
      // The answer's own id is the key, so a second try after a lost reply stores nothing twice.
      const outcome = await tauri.submitFeedback(
        feedback.feedbackType,
        feedback.message,
        null,
        messageId,
        null,
      );
      // Only this message ever goes out under the key: a mismatch means that an earlier try has
      // arrived, from another version of Studio or of the system.
      if (outcome === "sent" || outcome === "keyMismatch") {
        answer("sent");
        if (!mountedRef.current) {
          notifications.show({ color: "success", message: t("Feedback.Success") });
        }
      } else fail(outcomeMessage(outcome, t));
    } catch (cause) {
      // Nothing here cancels a sending, so every failure is said.
      fail(transportMessage(cause, t) || t("Feedback.Error.DeliveryFailed"));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  if (feedback.answer) {
    return (
      <Text
        size="xs"
        c="dimmed"
        role="status"
        className={coachClasses.proposalCard}
        data-testid="personal-coach-feedback-answered"
      >
        {feedback.answer === "sent" ? t("Feedback.Success") : t("PersonalCoach.Feedback.Declined")}
      </Text>
    );
  }

  return (
    <Paper
      component="section"
      aria-labelledby={titleId}
      variant="inset"
      withBorder
      p="sm"
      radius="md"
      className={coachClasses.proposalCard}
      data-testid="personal-coach-feedback"
    >
      <Stack gap="xs">
        <Text id={titleId} size="sm" fw={600}>
          {t("PersonalCoach.Feedback.Title")}
        </Text>
        <Text size="sm" style={{ overflowWrap: "anywhere" }}>
          {feedback.text}
        </Text>
        <Group gap="xs">
          <Button
            size="xs"
            leftSection={<Send size="0.9rem" aria-hidden />}
            loading={sending}
            onClick={() => void send()}
          >
            {t("PersonalCoach.Feedback.Send")}
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={sending}
            onClick={() =>
              openFeedback({
                type: feedback.feedbackType,
                message: feedback.message,
                onSent: () => answer("sent"),
              })
            }
          >
            {t("PersonalCoach.Feedback.Edit")}
          </Button>
          <Button size="xs" variant="subtle" disabled={sending} onClick={() => answer("declined")}>
            {t("PersonalCoach.Feedback.Decline")}
          </Button>
        </Group>
        {error && (
          <Text size="xs" c="danger" role="alert">
            {error}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          {t("PersonalCoach.Feedback.Note")}
        </Text>
        <Group>
          <Button
            size="compact-xs"
            variant="subtle"
            aria-expanded={showsMessage}
            aria-controls={wholeId}
            onClick={() => setShowsMessage(!showsMessage)}
          >
            {showsMessage
              ? t("PersonalCoach.Feedback.HideMessage")
              : t("PersonalCoach.Feedback.ShowMessage")}
          </Button>
        </Group>
        <Collapse in={showsMessage} id={wholeId}>
          <Stack gap="xs">
            <Text size="xs" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {feedback.message}
            </Text>
            <Text size="xs" c="dimmed">
              {t("Feedback.MetadataNote")}
            </Text>
          </Stack>
        </Collapse>
      </Stack>
    </Paper>
  );
}
