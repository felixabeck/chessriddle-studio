import { Button, Card, Group, Select, Stack, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AiConnectionGate } from "@/components/panels/coach/AiModelSelection";
import { usePersonalCoachErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import {
  coachConnectionsAtom,
  coachSelectionAtom,
  effectiveCoachConnection,
  selectCoachConnection,
} from "@/state/coach";
import {
  assistantDockModeAtom,
  assistantPanelOpenAtom,
  coachConnectionHandlesAtom,
  coachEnabledAtom,
} from "@/state/coachAvailability";
import {
  PERSONAL_COACH_NOTICE_VERSION,
  personalCoachNoticeAcceptedAtom,
  isPersonalCoachNoticeChangedAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import {
  personalCoachChangedCardDismissedAtom,
  personalCoachIntroDismissedAtom,
} from "@/state/personalCoachIntro";
import classes from "./CoachPage.module.css";
import { PersonalCoachNoticeModal } from "./PersonalCoachNoticeModal";

/** Which form of the card a connection gets: none, the first-time one, or "it has changed". */
type IntroCardForm = "first" | "changed" | null;

type IntroCardState = {
  accepted: readonly string[];
  isChanged: (connection: string) => boolean;
  introDismissed: boolean;
  changedDismissed: boolean;
};

/**
 * The card's form for a connection (`null`: none known yet). A connection whose acceptance was
 * dropped by a new notice text gets the "changed" form until that form is put away for the current
 * text, never the first-time form; every other connection gets the first-time form unless it was
 * put away (step 8b, D4).
 */
function introCardForm(connection: string | null, state: IntroCardState): IntroCardForm {
  if (connection && state.accepted.includes(connection)) return null;
  if (connection && state.isChanged(connection)) return state.changedDismissed ? null : "changed";
  return state.introDismissed ? null : "first";
}

/**
 * The connection the card speaks for and its form. A chosen connection decides alone. With none
 * chosen, the first connection whose acceptance a new notice text dropped gets the "changed" form
 * unless it was put away; otherwise the first-time form shows while it is not put away and there
 * is no connection yet or one that is neither on nor changed.
 */
function chooseIntroCard(
  chosen: string | null,
  candidates: readonly string[],
  state: IntroCardState,
): { connection: string | null; form: IntroCardForm } {
  if (chosen) return { connection: chosen, form: introCardForm(chosen, state) };
  const changed = candidates.find((candidate) => introCardForm(candidate, state) === "changed");
  if (changed) return { connection: changed, form: "changed" };
  const firstFits =
    candidates.length === 0
      ? !state.introDismissed
      : candidates.some((candidate) => introCardForm(candidate, state) === "first");
  return { connection: null, form: firstFits ? "first" : null };
}

function useIntroCardState(): IntroCardState {
  return {
    accepted: useAtomValue(personalCoachNoticeAcceptedAtom),
    isChanged: useAtomValue(isPersonalCoachNoticeChangedAtom),
    introDismissed: useAtomValue(personalCoachIntroDismissedAtom),
    changedDismissed:
      useAtomValue(personalCoachChangedCardDismissedAtom) === PERSONAL_COACH_NOTICE_VERSION,
  };
}

/**
 * Inner body mounted only when the introduction card may be shown (Coach available, and a form
 * for the known chosen connection, or for some connection when none is known yet).
 * Reads `coachConnectionsAtom` without mounting `coachModelsAtom` (no model fetch).
 */
function CoachIntroCardBody({ cardState }: { cardState: IntroCardState }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errors = usePersonalCoachErrorMessages();
  const setDismissed = useSetAtom(personalCoachIntroDismissedAtom);
  const setChangedDismissed = useSetAtom(personalCoachChangedCardDismissedAtom);
  const setAccepted = useSetAtom(personalCoachNoticeAcceptedAtom);
  const setDockMode = useSetAtom(assistantDockModeAtom);
  const setDockOpen = useSetAtom(assistantPanelOpenAtom);
  const [connectionsState, reloadConnections] = useAtom(coachConnectionsAtom);
  const [selection, setSelection] = useAtom(coachSelectionAtom);
  const [noticeOpen, setNoticeOpen] = useState(false);

  const listed = connectionsState.status === "ready" ? connectionsState.connections : [];
  const readyConnections = listed.filter((connection) => connection.status === "ready");
  const chosenConnection = effectiveCoachConnection(selection.connection, listed);
  const choice = chooseIntroCard(
    chosenConnection?.handle ?? null,
    readyConnections.map((connection) => connection.handle),
    cardState,
  );
  // With none chosen among several, the card may speak for a connection whose notice changed.
  const cardConnection =
    readyConnections.find((connection) => connection.handle === choice.connection) ?? null;

  if (connectionsState.status === "loading") return null;

  const form = choice.form;
  if (form === null) return null;
  const changed = form === "changed";

  const openAiSettings = () => {
    void navigate({ to: "/settings", search: { category: "coach" } });
  };

  return (
    <Card withBorder radius="lg" p="md" data-testid="coach-intro-card" data-form={form}>
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Title order={3} size="h4">
            {changed ? t("PersonalCoach.Intro.Changed.Title") : t("PersonalCoach.Intro.Title")}
          </Title>
          <Button
            variant="subtle"
            size="xs"
            className={classes.introDismiss}
            onClick={() =>
              changed ? setChangedDismissed(PERSONAL_COACH_NOTICE_VERSION) : setDismissed(true)
            }
          >
            {t("PersonalCoach.Intro.Dismiss")}
          </Button>
        </Group>
        <Text size="sm" className={classes.introBody}>
          {changed && cardConnection
            ? t("PersonalCoach.Intro.Changed.Body", { provider: cardConnection.label })
            : t("PersonalCoach.Intro.Body")}
        </Text>
        <AiConnectionGate
          connectionsState={connectionsState}
          readyConnections={readyConnections}
          errors={errors}
          noConnectionText={t("PersonalCoach.NoConnection")}
          onReload={() => void reloadConnections()}
          onOpenSettings={openAiSettings}
        >
          <Group gap="sm" align="flex-end" wrap="wrap">
            {/* Also with one: it is not taken by itself while the chosen connection is out of reach. */}
            {(readyConnections.length >= 2 || !cardConnection) && (
              <Select
                size="sm"
                aria-label={t("Coach.Connection")}
                placeholder={t("Coach.ChooseConnection")}
                value={cardConnection?.handle ?? null}
                data={readyConnections.map((c) => ({ value: c.handle, label: c.label }))}
                onChange={(value) => {
                  if (!value) return;
                  setSelection(selectCoachConnection(value));
                }}
              />
            )}
            <Button disabled={!cardConnection} onClick={() => setNoticeOpen(true)}>
              {changed ? t("PersonalCoach.Intro.Changed.Review") : t("PersonalCoach.ShowNotice")}
            </Button>
          </Group>
        </AiConnectionGate>
        {noticeOpen && cardConnection && (
          <PersonalCoachNoticeModal
            provider={cardConnection.label}
            onCancel={() => setNoticeOpen(false)}
            onAccept={() => {
              setAccepted(
                withPersonalCoachNoticeAccepted(cardState.accepted, cardConnection.handle),
              );
              if (!chosenConnection) setSelection(selectCoachConnection(cardConnection.handle));
              setNoticeOpen(false);
              setDockMode("coach");
              setDockOpen(true);
            }}
          />
        )}
      </Stack>
    </Card>
  );
}

/**
 * Introduction card shown at the top of the Coach page while the Coach is available and the
 * chosen connection has not accepted the Coach's notice (C6): the first-time form until it is
 * put away, or, for a connection whose acceptance a new notice text dropped, the "changed" form
 * until that is put away for the current text (step 8b). Never reads the keyring or fetches models
 * while no form can show.
 */
export function CoachIntroCard() {
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const handles = useAtomValue(coachConnectionHandlesAtom);
  const selection = useAtomValue(coachSelectionAtom);
  const cardState = useIntroCardState();

  if (!coachEnabled || handles === null) return null;

  // Avoid a keyring read when no form can show for the known chosen handle, or, with none known,
  // for the known handles.
  const knownChosenHandle =
    selection.connection && handles.includes(selection.connection)
      ? selection.connection
      : handles.length === 1
        ? handles[0]
        : null;
  if (chooseIntroCard(knownChosenHandle, handles, cardState).form === null) return null;

  return <CoachIntroCardBody cardState={cardState} />;
}
