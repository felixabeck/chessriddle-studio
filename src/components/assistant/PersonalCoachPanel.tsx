import { Button, Stack, Text } from "@mantine/core";
import { useRouterState } from "@tanstack/react-router";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PersonalCoachNoticeModal } from "@/components/coach/PersonalCoachNoticeModal";
import { AiComposer } from "@/components/panels/coach/AiComposer";
import {
  AiConnectionGate,
  AiModelControls,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import {
  AiAnswerStatus,
  AiRunningTurnView,
  AiTranscriptFrame,
} from "@/components/panels/coach/AiTranscriptFrame";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { CoachText } from "@/components/panels/coach/CoachText";
import { usePersonalCoachErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import {
  type PersonalAnswerMessage,
  type PersonalMessage,
  type PersonalRunningTurn,
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import {
  sendPersonalCoachMessage,
  startNewPersonalConversation,
  stopPersonalCoachTurn,
} from "@/state/personalCoachTurns";
import { pageKindOf } from "@/utils/coach/pageKind";

export type PersonalCoachPanelProps = {
  openSettings: () => void | Promise<unknown>;
};

const Answer = memo(function Answer({ message }: { message: PersonalAnswerMessage }) {
  const errors = usePersonalCoachErrorMessages();
  const errorText = message.error ? errors[message.error] : undefined;

  return (
    <div data-testid="personal-coach-answer">
      {message.text.length > 0 && (
        <div className={coachClasses.answer}>
          <CoachText text={message.text} />
        </div>
      )}
      <AiAnswerStatus state={message.state} error={message.error} errorText={errorText} />
    </div>
  );
});

function Running({ turn }: { turn: PersonalRunningTurn }) {
  const { t } = useTranslation();
  const activity = turn.stopping
    ? t("Coach.Stopping")
    : turn.activity
      ? turn.activity.text
        ? t("PersonalCoach.LookingUpDetail", { detail: turn.activity.text })
        : t("PersonalCoach.LookingUp")
      : t("Coach.Thinking");

  return (
    <AiRunningTurnView
      question={turn.question}
      text={turn.text}
      activity={activity}
      testId="personal-coach-running"
    />
  );
}

function PersonalTranscript({
  messages,
  running,
}: {
  messages: readonly PersonalMessage[];
  running: PersonalRunningTurn | null;
}) {
  return (
    <>
      {messages.map((message) =>
        message.role === "user" ? (
          <div
            key={message.id}
            className={coachClasses.question}
            data-testid="personal-coach-question"
          >
            {message.text}
          </div>
        ) : (
          <Answer key={message.id} message={message} />
        ),
      )}
      {running && !running.orphaned && <Running turn={running} />}
    </>
  );
}

/**
 * The personal Coach's conversation body (C6). Makes no layout assumptions about the dock that
 * wraps it; the composer's draft lives in window state (`personalDraftAtom`).
 */
function PersonalCoachPanel({ openSettings }: PersonalCoachPanelProps) {
  const { t, i18n } = useTranslation();
  const errors = usePersonalCoachErrorMessages();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const atoms = useAtomStore();

  const conversation = useAtomValue(personalConversationAtom);
  const running = useAtomValue(personalRunningTurnAtom);
  const [draft, setDraft] = useAtom(personalDraftAtom);
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const [noticeOpen, setNoticeOpen] = useState(false);

  const modelSelection = useAiModelSelection();
  const { connectionsState, reloadConnections, connections, chosen } = modelSelection;

  const { messages } = conversation;
  const shownTurn = running && !running.orphaned ? running : null;

  const last = messages.at(-1);
  const signInEnded = last?.role === "assistant" && last.error === "signInAgain" ? last.id : null;
  useEffect(() => {
    if (signInEnded) void reloadConnections();
  }, [signInEnded, reloadConnections]);

  const connectionAccepted = Boolean(
    chosen.connection && accepted.includes(chosen.connection.handle),
  );
  const question = draft.trim();
  const ready = Boolean(chosen.connection && chosen.model && connectionAccepted);
  const missingChoice = aiSelectionHint(modelSelection, errors, t);

  const submit = () => {
    if (!ready || running || question === "" || !chosen.connection || !chosen.model) return;
    setDraft("");
    void sendPersonalCoachMessage(atoms, {
      question,
      connection: chosen.connection.handle,
      model: chosen.model.id,
      effort: chosen.effort,
      language: i18n.language,
      page: pageKindOf(pathname),
    });
  };

  return (
    <AiConnectionGate
      connectionsState={connectionsState}
      readyConnections={connections}
      errors={errors}
      noConnectionText={t("PersonalCoach.NoConnection")}
      onReload={() => void reloadConnections()}
      onOpenSettings={() => void openSettings()}
    >
      <div className={coachClasses.panel} data-testid="personal-coach-body">
        {connectionAccepted ? (
          <>
            <AiTranscriptFrame
              isEmpty={messages.length === 0 && !shownTurn}
              emptyText={t("PersonalCoach.Empty")}
              scrollKey={`${messages.length}:${shownTurn?.text.length ?? 0}:${shownTurn?.activity?.text ?? ""}`}
            >
              <PersonalTranscript messages={messages} running={shownTurn} />
            </AiTranscriptFrame>
            <AiComposer
              draft={draft}
              onDraftChange={setDraft}
              onSubmit={submit}
              onStop={() => stopPersonalCoachTurn(atoms)}
              running={Boolean(running)}
              stopping={running?.stopping ?? false}
              canSend={ready && question !== ""}
              placeholder={t("PersonalCoach.Ask")}
              ariaLabel={t("PersonalCoach.Ask")}
              missingChoice={missingChoice}
              onRetryModels={modelSelection.retryModels}
              controls={
                <AiModelControls
                  state={modelSelection}
                  errors={errors}
                  newConversationDisabled={messages.length === 0 && !running}
                  onNewConversation={() => startNewPersonalConversation(atoms)}
                />
              }
            />
          </>
        ) : (
          <>
            <div className={coachClasses.transcript}>
              <Stack gap="sm" p="md" data-testid="personal-coach-gate">
                {chosen.connection ? (
                  <>
                    <Text size="sm">{t("PersonalCoach.Intro.Body")}</Text>
                    <div>
                      <Button onClick={() => setNoticeOpen(true)}>
                        {t("PersonalCoach.TurnOn")}
                      </Button>
                    </div>
                  </>
                ) : (
                  <Text size="sm" c="dimmed">
                    {missingChoice ?? t("Coach.ChooseConnection")}
                  </Text>
                )}
              </Stack>
            </div>
            <div className={coachClasses.composer}>
              <AiModelControls
                state={modelSelection}
                errors={errors}
                newConversationDisabled={messages.length === 0 && !running}
                onNewConversation={() => startNewPersonalConversation(atoms)}
              />
            </div>
          </>
        )}
        {noticeOpen && chosen.connection && (
          <PersonalCoachNoticeModal
            provider={chosen.connection.label}
            onCancel={() => setNoticeOpen(false)}
            onAccept={() => {
              if (!chosen.connection) return;
              setAccepted(withPersonalCoachNoticeAccepted(accepted, chosen.connection.handle));
              setNoticeOpen(false);
            }}
          />
        )}
      </div>
    </AiConnectionGate>
  );
}

export default PersonalCoachPanel;
