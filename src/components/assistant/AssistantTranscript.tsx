import { memo } from "react";
import { useTranslation } from "react-i18next";
import { AiAnswerStatus, AiRunningTurnView } from "@/components/panels/coach/AiTranscriptFrame";
import { ChatQuestion } from "@/components/panels/coach/ChatPictures";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { CoachText } from "@/components/panels/coach/CoachText";
import { MESSAGE_ATTRIBUTE } from "@/components/panels/coach/transcriptPosition";
import { useAssistantErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import type {
  AssistantAnswerMessage,
  AssistantMessage,
  AssistantRunningTurn,
} from "@/state/assistant";
import { AssistantTargetLink } from "./AssistantTargetLink";
import type { AssistantTargetActions, AssistantTargetEntry } from "./targets";

const Answer = memo(function Answer({
  message,
  newest,
  targets,
  targetActions,
}: {
  message: AssistantAnswerMessage;
  newest: boolean;
  targets: ReadonlyMap<string, AssistantTargetEntry>;
  targetActions: AssistantTargetActions;
}) {
  const { t } = useTranslation();
  const errors = useAssistantErrorMessages();
  const errorText =
    message.localError === "topicsLoadFailed"
      ? t("Assistant.Error.TopicsLoadFailed")
      : message.error
        ? errors[message.error]
        : undefined;

  return (
    <div data-testid="assistant-answer" {...{ [MESSAGE_ATTRIBUTE]: message.id }}>
      {message.segments.length > 0 && (
        <div className={coachClasses.answer}>
          {message.segments.map((segment, index) => {
            if (segment.type === "text") {
              return <CoachText key={index} text={segment.text} />;
            }
            const entry = targets.get(segment.target);
            if (!entry) {
              return <CoachText key={index} text={segment.target} />;
            }
            return (
              <AssistantTargetLink
                key={index}
                entry={entry}
                actions={targetActions}
                feedbackDraft={message.feedbackDraft}
              />
            );
          })}
        </div>
      )}
      <AiAnswerStatus
        state={message.state}
        error={message.error}
        errorText={errorText}
        failedModel={message.model}
        newest={newest}
      />
    </div>
  );
});

function Running({ turn }: { turn: AssistantRunningTurn }) {
  const { t } = useTranslation();
  const activity = turn.stopping
    ? t("Coach.Stopping")
    : turn.readingTopics && turn.readingTopics.length > 0
      ? t("Assistant.ReadingTopics")
      : t("Coach.Thinking");
  return (
    <AiRunningTurnView
      turn={turn}
      activity={activity}
      testId="assistant-running"
      renderText={(text) => (
        <div className={coachClasses.answer}>
          <CoachText text={text} />
        </div>
      )}
    />
  );
}

/** The window's Assistant conversation: each question with its answer, then the running turn. */
export function AssistantTranscript({
  messages,
  running,
  targets,
  targetActions,
}: {
  messages: readonly AssistantMessage[];
  running: AssistantRunningTurn | null;
  targets: ReadonlyMap<string, AssistantTargetEntry>;
  targetActions: AssistantTargetActions;
}) {
  return (
    <>
      {messages.map((message, index) =>
        message.role === "user" ? (
          <ChatQuestion
            key={message.id}
            messageId={message.id}
            text={message.text}
            pictures={message.pictures}
            testId="assistant-question"
          />
        ) : (
          <Answer
            key={message.id}
            message={message}
            newest={index === messages.length - 1 && !running}
            targets={targets}
            targetActions={targetActions}
          />
        ),
      )}
      {running && !running.orphaned && <Running turn={running} />}
    </>
  );
}
