import { Button, List, Stack, Text, Title } from "@mantine/core";
import { useAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import {
  personalCoachNoticeAcceptedAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";

/** One section of the notice: a small heading and its list. */
function NoticeSection({ id, title, items }: { id: string; title: string; items: string[] }) {
  return (
    <Stack gap={6} data-testid={`personal-coach-notice-${id}`}>
      <Title order={3} size="h6">
        {title}
      </Title>
      <List size="sm" spacing={4}>
        {items.map((item) => (
          <List.Item key={item}>{item}</List.Item>
        ))}
      </List>
    </Stack>
  );
}

/**
 * First-use disclosure dialog of the Coach for a connection (C1), asked before its first question.
 * Names every kind of data sent to the provider, in sections by when it is sent, and states what
 * the Coach may change and which of its changes have no undo. Each heading and item has a key of its own, so the
 * completeness check makes every catalogue carry all of them.
 */
export function PersonalCoachNoticeModal({
  provider,
  onCancel,
  onAccept,
}: {
  provider: string;
  onCancel: () => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AiNoticeModal
      title={t("PersonalCoach.Notice.Title")}
      size="lg"
      body={
        <Stack gap="md">
          <Text size="sm">{t("PersonalCoach.Notice.Intro", { provider })}</Text>
          <NoticeSection
            id="every-question"
            title={t("PersonalCoach.Notice.EveryQuestion.Title")}
            items={[
              t("PersonalCoach.Notice.EveryQuestion.Conversation"),
              t("PersonalCoach.Notice.EveryQuestion.Pictures"),
              t("PersonalCoach.Notice.EveryQuestion.Profile"),
              t("PersonalCoach.Notice.EveryQuestion.Notes"),
              t("PersonalCoach.Notice.EveryQuestion.Log"),
              t("PersonalCoach.Notice.EveryQuestion.Calendar"),
              t("PersonalCoach.Notice.EveryQuestion.Materials"),
              t("PersonalCoach.Notice.EveryQuestion.Games"),
              t("PersonalCoach.Notice.EveryQuestion.Overview"),
              t("PersonalCoach.Notice.EveryQuestion.Page"),
            ]}
          />
          <NoticeSection
            id="look-up"
            title={t("PersonalCoach.Notice.LookUp.Title")}
            items={[
              t("PersonalCoach.Notice.LookUp.Notebook"),
              t("PersonalCoach.Notice.LookUp.Background"),
              t("PersonalCoach.Notice.LookUp.Games"),
              t("PersonalCoach.Notice.LookUp.Repertoire"),
              t("PersonalCoach.Notice.LookUp.RepertoireCheck"),
              t("PersonalCoach.Notice.LookUp.PracticeSessions"),
              t("PersonalCoach.Notice.LookUp.AccountPuzzles"),
              t("PersonalCoach.Notice.LookUp.TrainingOptions"),
              t("PersonalCoach.Notice.LookUp.Settings"),
              t("PersonalCoach.Notice.LookUp.StudioHelp"),
              t("PersonalCoach.Notice.LookUp.OwnGames"),
              t("PersonalCoach.Notice.LookUp.Databases"),
              t("PersonalCoach.Notice.LookUp.OpeningBooks"),
              t("PersonalCoach.Notice.LookUp.File"),
              t("PersonalCoach.Notice.LookUp.Engine"),
            ]}
          />
          <NoticeSection
            id="board"
            title={t("PersonalCoach.Notice.Board.Title")}
            items={[
              t("PersonalCoach.Notice.Board.Position"),
              t("PersonalCoach.Notice.Board.Repertoire"),
              t("PersonalCoach.Notice.Board.Review"),
              t("PersonalCoach.Notice.Board.Engine"),
            ]}
          />
          <NoticeSection
            id="on-start"
            title={t("PersonalCoach.Notice.OnStart.Title")}
            items={[
              t("PersonalCoach.Notice.OnStart.Job"),
              t("PersonalCoach.Notice.OnStart.ImportNotes"),
              t("PersonalCoach.Notice.OnStart.GameNotes"),
              t("PersonalCoach.Notice.OnStart.TrackingSheet"),
              t("PersonalCoach.Notice.OnStart.Picture"),
              t("PersonalCoach.Notice.OnStart.PracticeFeedback"),
            ]}
          />
          <Text size="sm">{t("PersonalCoach.Notice.Closing")}</Text>
        </Stack>
      }
      acceptLabel={t("PersonalCoach.Notice.Accept")}
      onCancel={onCancel}
      onAccept={onAccept}
    />
  );
}

/**
 * "Show the notice" for a connection that has not accepted it yet: opens the notice and, on
 * accepting, stores the acceptance for that connection. Used where the Coach is asked something
 * without the panel's composer (the imports).
 */
export function PersonalCoachNoticeButton({
  connection,
}: {
  connection: { handle: string; label: string };
}) {
  const { t } = useTranslation();
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="default" size="xs" onClick={() => setOpen(true)}>
        {t("PersonalCoach.ShowNotice")}
      </Button>
      {open && (
        <PersonalCoachNoticeModal
          provider={connection.label}
          onCancel={() => setOpen(false)}
          onAccept={() => {
            setAccepted(withPersonalCoachNoticeAccepted(accepted, connection.handle));
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
