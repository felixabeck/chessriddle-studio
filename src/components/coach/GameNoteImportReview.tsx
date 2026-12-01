import {
  Badge,
  Button,
  Group,
  Paper,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  Title,
} from "@mantine/core";
import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatMoveLabel } from "@/utils/moveNotation";
import type { CoachError, MistakeCategory } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import {
  type GameNoteProposalDraft,
  type GameNoteRun,
  isEmptyDraft,
  type ReviewTakeaway,
  unreadGames,
  updateGameNoteProposal,
} from "@/state/gameNoteImport";
import type { HistoryGame } from "@/utils/coach/gameHistory";
import { type GameNoteTakeawayDraft, validateGameNoteDraft } from "@/utils/coach/notebook";
import { formatGameNoteFieldError } from "./GameNoteDialog";
import classes from "./CoachPage.module.css";
import { ScanCounts } from "./GameImportCounts";

/** "White – Black" as the game note shows its game. */
function players(game: HistoryGame): string {
  return `${game.snapshot.white} – ${game.snapshot.black}`;
}

/** A takeaway's move in the app language's piece letters, or "whole game", as the note card shows it. */
function useMoveLabel() {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  return (takeaway: ReviewTakeaway) =>
    takeaway.move
      ? formatMoveLabel(takeaway.move.moveLabel, formatSan)
      : t("Coach.Notebook.GameNote.WholeGame");
}

function toDraftTakeaway(takeaway: ReviewTakeaway): GameNoteTakeawayDraft {
  return {
    localId: takeaway.localId,
    movesBefore: takeaway.move?.movesBefore ?? null,
    positionFen: takeaway.move?.positionFen ?? null,
    moveSan: takeaway.move?.moveSan ?? null,
    moveLabel: takeaway.move?.moveLabel ?? null,
    categoryId: takeaway.categoryId,
    text: takeaway.text,
  };
}

/** A proposal checked against the game note's bounds (step 2b), as the save sends it. */
export function validateProposal(
  game: HistoryGame,
  draft: Pick<GameNoteProposalDraft, "conclusion" | "takeaways">,
  categories: readonly MistakeCategory[],
) {
  const { mainlineMoves: _moves, ...snapshot } = game.snapshot;
  return validateGameNoteDraft({
    snapshot,
    conclusion: draft.conclusion,
    principleMarks: [],
    takeaways: draft.takeaways.map(toDraftTakeaway),
    validCategoryIds: new Set(categories.map((category) => category.id)),
  });
}

/**
 * The review of a run (Coach step 5b, H3): one row per game with a proposal, newest first, with
 * its switch and an editor of its own; below, the games not read, the games with nothing to
 * note, and what the listing left out.
 */
export function GameNoteImportReview({
  run,
  categories,
  errors,
  onChange,
}: {
  run: GameNoteRun;
  categories: readonly MistakeCategory[];
  errors: Record<CoachError, string>;
  onChange: (next: GameNoteRun) => void;
}) {
  const { t } = useTranslation();
  const unread = unreadGames(run);
  return (
    <Stack gap="lg" data-testid="game-import-review">
      {run.stop && (
        <Text size="sm" c="dimmed" data-testid="game-import-stopped">
          {run.stop.kind === "stopped"
            ? t("Coach.GameImport.Review.Stopped")
            : run.stop.kind === "failuresInARow"
              ? t("Coach.GameImport.Review.FailuresInARow", { error: errors[run.stop.error] })
              : t("Coach.GameImport.Review.StoppedByError", { error: errors[run.stop.error] })}{" "}
          {unread > 0 ? t("Coach.GameImport.Review.Unread", { count: unread }) : null}
        </Text>
      )}
      {run.proposals.length === 0 && (
        <Text size="sm" c="dimmed" data-testid="game-import-review-empty">
          {t("Coach.GameImport.Review.Empty")}
        </Text>
      )}
      {run.proposals.map((draft) => (
        <ProposalCard
          key={draft.game}
          game={run.games[draft.game]}
          draft={draft}
          categories={categories}
          onChange={(patch) => onChange(updateGameNoteProposal(run, draft.game, patch))}
        />
      ))}
      <NotImported run={run} errors={errors} />
    </Stack>
  );
}

type ProposalPatch = Partial<Pick<GameNoteProposalDraft, "include" | "conclusion" | "takeaways">>;

function ProposalCard({
  game,
  draft,
  categories,
  onChange,
}: {
  game: HistoryGame;
  draft: GameNoteProposalDraft;
  categories: readonly MistakeCategory[];
  onChange: (patch: ProposalPatch) => void;
}) {
  const { t } = useTranslation();
  const moveLabel = useMoveLabel();
  const [editing, setEditing] = useState(false);
  const empty = isEmptyDraft(draft);
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const meta = [game.snapshot.date, game.snapshot.result].filter((part) => part.trim() !== "");
  return (
    <Paper withBorder radius="lg" p="sm" data-testid="game-import-proposal">
      <Stack gap="xs">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Stack gap={0} style={{ minWidth: 0 }}>
            <Text fw={600} size="sm" style={{ overflowWrap: "anywhere" }}>
              {players(game)}
            </Text>
            {meta.length > 0 && (
              <Text size="xs" c="dimmed">
                {meta.join(" · ")}
              </Text>
            )}
          </Stack>
          <Switch
            checked={draft.include}
            disabled={empty}
            onChange={(event) => onChange({ include: event.currentTarget.checked })}
            label={t("Coach.Import.Review.Include")}
            labelPosition="left"
            size="sm"
            style={{ flexShrink: 0 }}
            data-testid="game-import-include"
          />
        </Group>
        {editing ? (
          <ProposalEditor
            game={game}
            draft={draft}
            categories={categories}
            onDone={(patch) => {
              onChange(patch);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            {empty && (
              <Text size="sm" c="dimmed" data-testid="game-import-proposal-empty">
                {t("Coach.GameImport.Review.EmptyOff")}
              </Text>
            )}
            {draft.conclusion.trim() !== "" && (
              <Text
                size="sm"
                style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                data-testid="game-import-conclusion"
              >
                {draft.conclusion}
              </Text>
            )}
            {draft.takeaways.length > 0 && (
              <Stack gap={6}>
                {draft.takeaways.map((takeaway) => (
                  <Stack key={takeaway.localId} gap={2} data-testid="game-import-takeaway">
                    <Group gap="xs" wrap="wrap">
                      <Badge
                        size="sm"
                        variant="light"
                        color="gray"
                        tt="none"
                        className={classes.tabular}
                        data-testid="game-import-takeaway-move"
                      >
                        {moveLabel(takeaway)}
                      </Badge>
                      {takeaway.categoryId && names.has(takeaway.categoryId) && (
                        <Badge
                          size="sm"
                          variant="default"
                          tt="none"
                          data-testid="game-import-takeaway-category"
                        >
                          {names.get(takeaway.categoryId)}
                        </Badge>
                      )}
                    </Group>
                    <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                      {takeaway.text}
                    </Text>
                  </Stack>
                ))}
              </Stack>
            )}
            <Group gap="xs">
              <Button
                size="compact-sm"
                variant="subtle"
                leftSection={<Pencil size="0.875rem" aria-hidden />}
                onClick={() => setEditing(true)}
                data-testid="game-import-edit"
              >
                {t("Coach.Import.Review.Edit")}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Paper>
  );
}

/**
 * The review's own editor: the conclusion, and each takeaway's text and kind of mistake, with
 * removing a takeaway, checked against the game note's bounds with the reason beside the field.
 */
function ProposalEditor({
  game,
  draft,
  categories,
  onDone,
  onCancel,
}: {
  game: HistoryGame;
  draft: GameNoteProposalDraft;
  categories: readonly MistakeCategory[];
  onDone: (patch: ProposalPatch) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const moveLabel = useMoveLabel();
  const [conclusion, setConclusion] = useState(draft.conclusion);
  const [takeaways, setTakeaways] = useState(draft.takeaways);
  const validation = validateProposal(game, { conclusion, takeaways }, categories);
  const invalid =
    Boolean(validation.conclusionError || validation.takeawaysError || validation.formError) ||
    Object.keys(validation.takeawayErrors).length > 0;
  const categoryOptions = [
    { value: "", label: t("Coach.Notebook.GameNote.NoCategory") },
    ...categories.map((category) => ({ value: category.id, label: category.name })),
  ];
  const change = (localId: string, patch: Partial<ReviewTakeaway>) =>
    setTakeaways((current) =>
      current.map((takeaway) =>
        takeaway.localId === localId ? { ...takeaway, ...patch } : takeaway,
      ),
    );

  return (
    <Stack gap="sm" data-testid="game-import-editor">
      <Textarea
        label={t("Coach.Notebook.GameNote.ConclusionLabel")}
        autosize
        minRows={2}
        maxRows={10}
        value={conclusion}
        onChange={(event) => setConclusion(event.currentTarget.value)}
        error={formatGameNoteFieldError(t, validation.conclusionError)}
        data-testid="game-import-editor-conclusion"
      />
      {takeaways.map((takeaway) => (
        <Paper
          key={takeaway.localId}
          variant="inset"
          withBorder
          radius="md"
          p="xs"
          data-testid="game-import-editor-takeaway"
        >
          <Stack gap="xs">
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Text size="xs" fw={500} className={classes.tabular}>
                {moveLabel(takeaway)}
              </Text>
              <IconAction
                variant="subtle"
                color="gray"
                size="sm"
                label={t("Coach.Notebook.GameNote.RemoveTakeaway")}
                onClick={() =>
                  setTakeaways((current) =>
                    current.filter((item) => item.localId !== takeaway.localId),
                  )
                }
                data-testid="game-import-editor-remove"
              >
                <Trash2 size="0.875rem" aria-hidden />
              </IconAction>
            </Group>
            <Textarea
              aria-label={t("Coach.Notebook.GameNote.TakeawayTextLabel")}
              autosize
              minRows={1}
              maxRows={6}
              value={takeaway.text}
              onChange={(event) => change(takeaway.localId, { text: event.currentTarget.value })}
              error={formatGameNoteFieldError(t, validation.takeawayErrors[takeaway.localId])}
              data-testid="game-import-editor-takeaway-text"
            />
            <Select
              aria-label={t("Coach.Notebook.GameNote.CategoryLabel")}
              allowDeselect={false}
              data={categoryOptions}
              value={takeaway.categoryId ?? ""}
              onChange={(value) => change(takeaway.localId, { categoryId: value || null })}
              data-testid="game-import-editor-category"
            />
          </Stack>
        </Paper>
      ))}
      {validation.takeawaysError && (
        <Text size="xs" c="danger">
          {formatGameNoteFieldError(t, validation.takeawaysError)}
        </Text>
      )}
      <Group gap="xs" justify="flex-end">
        <Button size="xs" variant="subtle" onClick={onCancel}>
          {t("Common.Cancel")}
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={invalid}
          onClick={() => onDone({ conclusion, takeaways })}
          data-testid="game-import-editor-done"
        >
          {t("Coach.Import.Review.EditDone")}
        </Button>
      </Group>
    </Stack>
  );
}

/** The games not read, those with nothing to note, and the listing's counts. */
function NotImported({ run, errors }: { run: GameNoteRun; errors: Record<CoachError, string> }) {
  const { t } = useTranslation();
  return (
    <Paper variant="inset" withBorder radius="lg" p="sm" data-testid="game-import-not-imported">
      <Stack gap="sm">
        {run.notRead.length > 0 && (
          <Stack gap={4} data-testid="game-import-not-read">
            <Title order={3} size="h5">
              {t("Coach.GameImport.Review.NotRead", { count: run.notRead.length })}
            </Title>
            {run.notRead.map(({ game, error }) => (
              <Text key={game} size="sm" style={{ overflowWrap: "anywhere" }}>
                {players(run.games[game])}: {errors[error]}
              </Text>
            ))}
          </Stack>
        )}
        {run.nothingToNote.length > 0 && (
          <Stack gap={4} data-testid="game-import-nothing">
            <Title order={3} size="h5">
              {t("Coach.GameImport.Review.Nothing", { count: run.nothingToNote.length })}
            </Title>
            {run.nothingToNote.map((game) => (
              <Text key={game} size="sm" style={{ overflowWrap: "anywhere" }}>
                {players(run.games[game])}
              </Text>
            ))}
          </Stack>
        )}
        <Stack gap={4}>
          <Title order={3} size="h5">
            {t("Coach.GameImport.Review.LeftBefore")}
          </Title>
          <ScanCounts counts={run.counts} lastError={run.lastReadError} framed={false} />
        </Stack>
      </Stack>
    </Paper>
  );
}
