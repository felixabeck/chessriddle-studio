import { Button, Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { ProposedTakeaway } from "@/bindings";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import type { PersonalGameNoteProposalMessage } from "@/state/personalCoach";

/** Where the card's actions work: the board panel whose game still has the proposal's moves. */
export type GameNoteProposalActions = {
  /** The main-line index of a takeaway's move in this game, or `null` for the whole game. */
  moveIndexOf: (takeaway: ProposedTakeaway) => number | null;
  /** Moves the board to the position before the main-line move at `index`. */
  goToMove: (index: number) => void;
  /** Opens the game note dialog with the proposal laid over the game's note. */
  review: () => void;
  /** Opens the game note dialog with the saved note as it is (step 11b, T6). */
  openNote: () => void;
};

function takeawayLabel(takeaway: ProposedTakeaway): string {
  return `${takeaway.moveNumber}${takeaway.side === "white" ? "." : "..."}`;
}

/**
 * The game note a debrief proposed, under its answer (step 4, K4). With `actions` (the body in a
 * board panel beside the same game) a takeaway whose move is on the main line moves the board
 * there and "Review this note" opens the game note dialog; everywhere else the card shows the
 * note as text, names its game and says where it can be reviewed. Once the player saved the note
 * with it (step 11b, T6), every surface says so, and a board panel opens the saved note instead.
 * Nothing is stored here.
 */
export function GameNoteProposalCard({
  proposal,
  actions,
}: {
  proposal: PersonalGameNoteProposalMessage;
  actions: GameNoteProposalActions | null;
}) {
  const { t } = useTranslation();
  const { note, game } = proposal;
  const located = note.takeaways.map((takeaway) => ({
    takeaway,
    index: actions ? actions.moveIndexOf(takeaway) : null,
  }));
  const atMoves = located.filter((item) => !actions || item.index !== null);
  const wholeGame = actions ? located.filter((item) => item.index === null) : [];
  const gameName = [game.white || "?", game.black || "?"].join(" – ");

  const takeawayRow = (takeaway: ProposedTakeaway, index: number | null, key: number) => {
    const body = (
      <>
        {takeaway.category && (
          <Text span size="xs" fw={600}>
            {takeaway.category}
            {": "}
          </Text>
        )}
        <Text span size="xs" style={{ overflowWrap: "anywhere" }}>
          {takeaway.text}
        </Text>
      </>
    );
    if (actions && index !== null) {
      return (
        <UnstyledButton
          key={key}
          className={coachClasses.proposalTakeaway}
          onClick={() => actions.goToMove(index)}
          data-testid="game-note-proposal-takeaway"
          aria-label={t("PersonalCoach.GameNoteProposal.GoToMove", {
            move: takeawayLabel(takeaway),
          })}
        >
          <Text span size="xs" fw={600} className={coachClasses.proposalMove}>
            {takeawayLabel(takeaway)}
          </Text>
          <span>{body}</span>
        </UnstyledButton>
      );
    }
    return (
      <div
        key={key}
        className={coachClasses.proposalTakeaway}
        data-testid="game-note-proposal-takeaway"
      >
        {index !== null || !actions ? (
          <Text span size="xs" fw={600} className={coachClasses.proposalMove}>
            {takeawayLabel(takeaway)}
          </Text>
        ) : null}
        <span>{body}</span>
      </div>
    );
  };

  return (
    <Paper
      variant="inset"
      withBorder
      p="sm"
      radius="md"
      className={coachClasses.proposalCard}
      data-testid="personal-coach-game-note-proposal"
    >
      <Stack gap="xs">
        <Group justify="space-between" align="baseline" gap="xs" wrap="wrap">
          <Text size="sm" fw={600}>
            {t("PersonalCoach.GameNoteProposal.Title")}
          </Text>
          {!actions && (
            <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
              {game.date ? `${gameName}, ${game.date}` : gameName}
            </Text>
          )}
        </Group>
        {note.conclusion.trim().length > 0 && (
          <Text size="xs" style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
            {note.conclusion}
          </Text>
        )}
        {atMoves.length > 0 && (
          <Stack gap={4}>
            {atMoves.map((item, key) => takeawayRow(item.takeaway, item.index, key))}
          </Stack>
        )}
        {wholeGame.length > 0 && (
          <Stack gap={4}>
            <Text size="xs" c="dimmed">
              {t("PersonalCoach.GameNoteProposal.WholeGame")}
            </Text>
            {wholeGame.map((item, key) => takeawayRow(item.takeaway, null, key))}
          </Stack>
        )}
        {proposal.saved ? (
          <Group gap="xs" align="center" wrap="wrap">
            <Text size="xs" fw={600} data-testid="game-note-proposal-saved">
              {t("PersonalCoach.GameNoteProposal.Saved")}
            </Text>
            {actions && (
              <Button
                size="xs"
                variant="default"
                onClick={actions.openNote}
                data-testid="game-note-proposal-open-note"
              >
                {t("PersonalCoach.GameNoteProposal.OpenNote")}
              </Button>
            )}
          </Group>
        ) : actions ? (
          <Group gap="xs">
            <Button
              size="xs"
              variant="filled"
              onClick={actions.review}
              data-testid="game-note-proposal-review"
            >
              {t("PersonalCoach.GameNoteProposal.Review")}
            </Button>
          </Group>
        ) : (
          <Text size="xs" c="dimmed" data-testid="game-note-proposal-elsewhere">
            {t("PersonalCoach.GameNoteProposal.Elsewhere")}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
