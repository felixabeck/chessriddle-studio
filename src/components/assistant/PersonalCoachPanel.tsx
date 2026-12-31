import { Button, Group, Stack, Text } from "@mantine/core";
import { ArrowUp, Pencil, X } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { INITIAL_FEN } from "chessops/fen";
import type {
  CoachChangeRecord,
  NotebookError,
  PersonalPlanProposal,
  PersonalSegment,
  TrainingPlan,
} from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { CoachChangeList, CoachUndoAll } from "@/components/coach/CoachChangeLine";
import {
  coachGameNoteOpenRequestAtom,
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachProfileViewAtom,
  coachProfileViewOfChange,
  coachSectionAtom,
  isInGameStore,
  openPlanProposalReview,
  openTrainingCalendarDay,
  openTrainingChange,
} from "@/components/coach/coachPageState";
import { PersonalCoachNoticeModal } from "@/components/coach/PersonalCoachNoticeModal";
import { PersonalPlanProposalCard } from "@/components/coach/PersonalPlanProposalCard";
import { PersonalFeedbackCard } from "@/components/coach/PersonalFeedbackCard";
import { PersonalTasksProposalCard } from "@/components/coach/PersonalTasksProposalCard";
import { RepertoireCheckLine } from "@/components/coach/RepertoireCheckLine";
import { CoachJobLine } from "@/components/coach/CoachJobLine";
import { repertoireLinkKey } from "@/components/coach/openRepertoireLink";
import { gameLinkTarget } from "@/components/coach/openReviewedGame";
import { reviewedGameKey, useOpenReviewedGame } from "@/components/coach/useOpenReviewedGame";
import { AiComposer } from "@/components/panels/coach/AiComposer";
import type { SpokenRange } from "@/utils/coach/answerSpeech";
import { isPlainEscape } from "@/utils/keyboardOwnership";
import { CoachReadAloud } from "./CoachReadAloud";
import { CoachReadingBar } from "./CoachReadingBar";
import { CoachVoiceOffer } from "./CoachVoiceOffer";
import { coachReadingAtom, spokenRanges } from "./coachReading";
import { markAskedByVoice } from "./coachVoiceInput";
import { useCoachVoiceInput } from "./useCoachVoiceInput";
import { questionBefore, useCoachReading } from "./useCoachReading";
import { ChatDropArea } from "@/components/panels/coach/ChatDropArea";
import { useSendWhenConnected } from "@/components/panels/coach/useSendWhenConnected";
import { useChatAttachments } from "@/components/panels/coach/useChatAttachments";
import { MAX_CHAT_PICTURES } from "@/state/aiTurnController";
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
import { ChatQuestion } from "@/components/panels/coach/ChatPictures";
import { MESSAGE_ATTRIBUTE } from "@/components/panels/coach/transcriptPosition";
import { CoachText } from "@/components/panels/coach/CoachText";
import {
  type CoachAnswerLink,
  CoachFailedLinesNote,
  CoachSegments,
  useCoachGameMoves,
  coachCheckingText,
  useCoachLineInsert,
  type CoachAnswerGames,
} from "@/components/panels/coach/CoachSegments";
import { useFormatSan } from "@/hooks/useFormatSan";
import { savedConversationSaveErrorAtom } from "@/state/savedConversations";
import { SavedConversationsMenu } from "./SavedConversationsMenu";
import { usePersonalCoachErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachRouteSearch, type CoachSearch } from "@/routes/coach";
import {
  type PersonalAnswerMessage,
  type PersonalMessage,
  type PersonalRunningActivity,
  type PersonalRunningTurn,
  isPersonalCoachNoticeChangedAtom,
  PERSONAL_COACH_DEFAULT_EFFORT,
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalAttachmentsAtom,
  personalDraftAtom,
  personalReturnedPicturesAtom,
  personalRunningTurnAtom,
  personalSetupCheckAtom,
  type PersonalWaitingQuestion,
  personalWaitingQuestionAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import {
  checkPersonalCoachSetup,
  refreshAfterCoachUndo,
  loadPersonalTurnChanges,
  returnWaitingQuestion,
  startNewPersonalConversation,
  stopPersonalCoachTurn,
  takeWaitingQuestion,
  type WaitingQuestionRefusal,
} from "@/state/personalCoachTurns";
import type { TreeStore } from "@/state/store/tree";
import { personalCoachSetupCardDismissedAtom } from "@/state/personalCoachIntro";
import { PersonalCoachGameLink } from "./PersonalCoachGameLink";
import { PersonalCoachPuzzleLink } from "./PersonalCoachPuzzleLink";
import { PersonalCoachRepertoireLink } from "./PersonalCoachRepertoireLink";
import { useAnswerGames } from "./useAnswerGames";
import { puzzleLinkKey, useOpenRecordedPuzzle } from "./useOpenRecordedPuzzle";
import { PersonalCoachSetupCard } from "./PersonalCoachSetupCard";
import { PersonalCoachStudioLink } from "./PersonalCoachStudioLink";
import { streamedSegments, withoutCoachMarks } from "./personalCoachMarks";
import {
  BoardCoachRequests,
  CoachPageStartRequests,
  StartQuestionModal,
  startBlocker,
  useStartProcedure,
} from "./personalCoachStart";
import type { PersonalBoardSend } from "@/state/personalCoachBoard";
import {
  personalBoardSend,
  type PersonalCoachBoardContext,
  usePersonalCoachSend,
} from "./usePersonalCoachSend";

export type PersonalCoachPanelProps = {
  openSettings: () => void | Promise<unknown>;
  /** Called when a click in the Coach has led to a page, which the Coach may be covering. */
  onPageOpened?: () => void;
  /** Present when the body is shown in a board panel of an analysis tab (step 4, K1). */
  board?: PersonalCoachBoardContext;
  /** Opens the engines page; shown at the board when no engine is usable. */
  openEngines?: () => void;
};

type BoardAnswer = NonNullable<PersonalAnswerMessage["board"]>;

/** Shows a game or a recorded puzzle an answer links to; one open of each kind runs per panel. */
type RenderLink = (link: CoachAnswerLink, key: number) => ReactNode;

/** What the links, moves and lines of an answer open, and which tab's board it is shown beside. */
type AnswerLinks = {
  renderLink: RenderLink;
  /** The board panel's tab; absent in the dock. */
  tab: string | undefined;
  games: ReturnType<typeof useAnswerGames>;
};

/**
 * The games of an answer asked at `board`, as seen from the board beside it. The tab it was asked
 * in shows that board's game only while it has not stepped on to another one.
 */
function gamesBeside(
  board: BoardAnswer | undefined,
  { tab, games }: AnswerLinks,
): CoachAnswerGames {
  const asked = board?.game ?? null;
  return {
    asked,
    shows: (game) =>
      games.shows(game) ||
      (game === asked && tab !== undefined && tab === board?.tab && games.origin === board.origin),
    open: (game, fen) => void games.open(game, fen),
  };
}

const NO_PATH: number[] = [];

/**
 * An answer's lines where they can be inserted, and its moves where they lead: in a board panel,
 * into and on its tab's game.
 */
function InsertableAnswerSegments({
  segments,
  board,
  store,
  links,
  spokenMarker,
  spokenRanges,
}: {
  segments: readonly PersonalSegment[];
  board: BoardAnswer | undefined;
  store: TreeStore;
  links: AnswerLinks;
  spokenMarker?: string | null;
  /** The places of the sentence being read aloud. */
  spokenRanges?: readonly SpokenRange[];
}) {
  const fen = board?.fen ?? INITIAL_FEN;
  const { orientation, insertTarget } = useCoachLineInsert(store, fen, board?.path ?? NO_PATH);
  const moveTarget = useCoachGameMoves(store);
  return (
    <CoachSegments
      segments={segments}
      fen={fen}
      orientation={orientation}
      insertTarget={insertTarget}
      renderLink={links.renderLink}
      moveTarget={moveTarget}
      games={gamesBeside(board, links)}
      spokenMarker={spokenMarker}
      spokenRanges={spokenRanges}
    />
  );
}

/**
 * A completed answer's prose, lines and game links (step 9, D8): lines insertable in a board
 * panel, previews only in the dock. Without a board part every line names its own start, so the
 * starting position is never used.
 */
function AnswerSegments({
  segments,
  board,
  store,
  links,
  spokenMarker,
  spokenRanges,
}: {
  segments: readonly PersonalSegment[];
  board: BoardAnswer | undefined;
  store: TreeStore | null;
  links: AnswerLinks;
  /** The line move being read aloud (`<segment>:<move>`), if any. */
  spokenMarker?: string | null;
  /** The places of the sentence being read aloud. */
  spokenRanges?: readonly SpokenRange[];
}) {
  if (store) {
    return (
      <InsertableAnswerSegments
        segments={segments}
        board={board}
        store={store}
        links={links}
        spokenMarker={spokenMarker}
        spokenRanges={spokenRanges}
      />
    );
  }
  return (
    <CoachSegments
      segments={segments}
      fen={board?.fen ?? INITIAL_FEN}
      orientation="white"
      standalone
      renderLink={links.renderLink}
      games={gamesBeside(board, links)}
      spokenMarker={spokenMarker}
      spokenRanges={spokenRanges}
    />
  );
}

function formatSetupError(t: ReturnType<typeof useTranslation>["t"], code: NotebookError): string {
  switch (code) {
    case "damaged":
      return t("Coach.Notebook.Error.Damaged");
    case "tooNew":
      return t("Coach.Notebook.Error.TooNew");
    case "unavailable":
      return t("Coach.Notebook.Error.Unavailable");
    default:
      return t("PersonalCoach.Setup.CheckFailed");
  }
}

const Answer = memo(function Answer({
  message,
  question,
  newest,
  conversationId,
  boardStore,
  links,
  onOpenChange,
  onChangeUndone,
  onRetryChanges,
  onReviewProposal,
  onShowCalendar,
}: {
  message: PersonalAnswerMessage;
  /** The question the answer replies to; its language counts when the answer's cannot be told. */
  question: string | null;
  /** The conversation's last message, with no turn running after it. */
  newest: boolean;
  /** The conversation the message belongs to. */
  conversationId: string;
  /** The tab's tree store when the body is shown in a board panel; `null` in the dock. */
  boardStore: TreeStore | null;
  links: AnswerLinks;
  onOpenChange: (change: CoachChangeRecord) => void;
  onChangeUndone: () => void;
  onRetryChanges: (messageId: string, turnId: string) => void;
  onReviewProposal: (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) => void;
  onShowCalendar: (day: string) => void;
}) {
  const { t } = useTranslation();
  const errors = usePersonalCoachErrorMessages();
  const errorText = message.error ? errors[message.error] : undefined;
  const loadedChanges = message.changes?.status === "loaded" ? message.changes.changes : null;
  const reading = useAtomValue(coachReadingAtom);
  const mine = reading?.messageId === message.id ? reading : null;

  return (
    <div data-testid="personal-coach-answer" {...{ [MESSAGE_ATTRIBUTE]: message.id }}>
      {message.segments
        ? message.segments.length > 0 && (
            <AnswerSegments
              segments={message.segments}
              board={message.board}
              store={boardStore}
              links={links}
              spokenMarker={mine?.marker}
              spokenRanges={spokenRanges(mine)}
            />
          )
        : message.text.length > 0 && (
            // A cancelled or failed answer: its text as written, never its marks.
            <div className={coachClasses.answer}>
              <CoachText text={withoutCoachMarks(message.text)} structure="lineStart" />
            </div>
          )}
      <AiAnswerStatus
        state={message.state}
        error={message.error}
        errorText={errorText}
        failedModel={message.model}
        newest={newest}
      />
      {message.state === "completed" && message.segments && message.segments.length > 0 && (
        <CoachReadAloud message={message} question={question} />
      )}
      {message.board?.failedLines !== undefined && <CoachFailedLinesNote />}
      {loadedChanges && loadedChanges.length > 0 && (
        <div className={coachClasses.changes} data-testid="personal-coach-changes">
          <CoachChangeList
            changes={loadedChanges}
            onOpen={onOpenChange}
            onUndone={onChangeUndone}
          />
          {message.turnId && (
            <CoachUndoAll
              turnId={message.turnId}
              changes={loadedChanges}
              onUndone={onChangeUndone}
            />
          )}
        </div>
      )}
      {message.changes?.status === "failed" && (
        <Group
          gap="xs"
          align="center"
          wrap="wrap"
          className={coachClasses.changesError}
          data-testid="personal-coach-changes-error"
        >
          <Text size="xs" c="danger">
            {t("PersonalCoach.Changes.LoadFailed")}
          </Text>
          {message.turnId && (
            <Button
              size="xs"
              variant="subtle"
              onClick={() => onRetryChanges(message.id, message.turnId!)}
              data-testid="personal-coach-changes-retry"
            >
              {t("Common.Retry")}
            </Button>
          )}
        </Group>
      )}
      {message.planProposal && (
        <PersonalPlanProposalCard
          proposal={message.planProposal}
          onReviewReady={onReviewProposal}
        />
      )}
      {message.tasksProposal && (
        <PersonalTasksProposalCard
          proposal={message.tasksProposal}
          conversationId={conversationId}
          messageId={message.id}
          onShowCalendar={onShowCalendar}
        />
      )}
      {message.feedback && (
        <PersonalFeedbackCard
          feedback={message.feedback}
          conversationId={conversationId}
          messageId={message.id}
        />
      )}
    </div>
  );
});

/** The shortest look-up text the activity line names. */
const MIN_SHOWN_LOOKUP_CHARS = 3;

function formatRunningActivity(
  t: ReturnType<typeof useTranslation>["t"],
  formatSan: (san: string) => string,
  activity: PersonalRunningActivity,
): string {
  switch (activity.source) {
    case "engine":
    case "database":
      return coachCheckingText(t, formatSan, {
        source: activity.source,
        line: activity.line ?? [],
        startHalfMoves: activity.startHalfMoves,
        beforeMove: activity.beforeMove,
      });
    case "lookingUp":
      // A query of one or two characters says nothing about what is looked up (step 8, R3.4).
      return activity.text && activity.text.trim().length >= MIN_SHOWN_LOOKUP_CHARS
        ? t("PersonalCoach.LookingUpDetail", { detail: activity.text })
        : t("PersonalCoach.LookingUp");
    case "noting":
      return activity.text
        ? t("PersonalCoach.NotingDetail", { detail: activity.text })
        : t("PersonalCoach.Noting");
    case "gameNote":
      return t("PersonalCoach.WritingGameNote");
    case "gameComment":
      return t("PersonalCoach.WritingGameComments");
    case "gameDetails":
      return t("PersonalCoach.WritingGameDetails");
    case "writingRepertoire":
      return t("PersonalCoach.WritingRepertoire");
    case "studio":
      return t("PersonalCoach.WorkingInStudio");
    case "findingGames":
      return t("PersonalCoach.FindingGames");
    case "readingGame":
      // The players' names come from the game sheet; rendered as text, never as markup.
      return activity.text
        ? t("PersonalCoach.ReadingGameDetail", { players: activity.text })
        : t("PersonalCoach.ReadingGame");
    case "searchingMaterials":
      // A material's title comes from the notebook; rendered as text, never as markup.
      return activity.text
        ? t("PersonalCoach.SearchingMaterialDetail", { title: activity.text })
        : t("PersonalCoach.SearchingMaterials");
    case "readingMaterial":
      return activity.text
        ? t("PersonalCoach.ReadingMaterialDetail", { title: activity.text })
        : t("PersonalCoach.ReadingMaterial");
    case "readingPictures":
      // The text is how many are read, such as "3 / 20".
      return activity.text
        ? t("PersonalCoach.ReadingPicturesDetail", { progress: activity.text })
        : t("PersonalCoach.ReadingPictures");
    case "searchingDatabase":
      // A database's title comes from the Library; rendered as text, never as markup.
      return activity.text
        ? t("PersonalCoach.SearchingDatabaseDetail", { title: activity.text })
        : t("PersonalCoach.SearchingDatabase");
    case "readingRepertoire":
      return t("PersonalCoach.ReadingRepertoire");
    case "preparingOpponent":
      // The opponent's name comes from a database; rendered as text, never as markup.
      return activity.text
        ? t("PersonalCoach.PreparingOpponentDetail", { player: activity.text })
        : t("PersonalCoach.PreparingOpponent");
    case "readingPractice":
      return t("PersonalCoach.ReadingPractice");
    case "readingOpeningBooks":
      return t("PersonalCoach.ReadingOpeningBooks");
    case "readingTrainingOptions":
      return t("PersonalCoach.ReadingTrainingOptions");
    case "readingHelp":
      return t("PersonalCoach.ReadingHelp");
    case "checkingAnswer":
      return t("PersonalCoach.CheckingAnswer");
  }
}

function Running({
  turn,
  boardStore,
  links,
}: {
  turn: PersonalRunningTurn;
  boardStore: TreeStore | null;
  links: AnswerLinks;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const activity = turn.stopping
    ? t("Coach.Stopping")
    : turn.activity
      ? formatRunningActivity(t, formatSan, turn.activity)
      : t("Coach.Thinking");

  return (
    <AiRunningTurnView
      turn={turn}
      activity={activity}
      testId="personal-coach-running"
      renderText={(text) => (
        <AnswerSegments
          segments={streamedSegments(text, turn.marks)}
          board={turn.board}
          store={boardStore}
          links={links}
        />
      )}
    />
  );
}

/**
 * The question waiting for the running answer (2026-12-10): shown after it, with how it will go
 * out, and ways to send it now (also Enter in the empty field), to edit it (also ↑) or to drop it.
 * `onSendNow` is left out while the answer is already being stopped.
 */
function WaitingQuestion({
  waiting,
  onSendNow,
  onEdit,
  onRemove,
}: {
  waiting: PersonalWaitingQuestion;
  onSendNow?: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={coachClasses.waiting} data-testid="personal-coach-waiting">
      <ChatQuestion
        text={waiting.request.question}
        pictures={waiting.request.pictures}
        testId="personal-coach-waiting-question"
      />
      <Group justify="space-between" gap={4} wrap="nowrap">
        <Text size="xs" c="dimmed">
          {onSendNow ? t("PersonalCoach.Waiting.LabelSendNow") : t("PersonalCoach.Waiting.Label")}
        </Text>
        <Group gap={2} wrap="nowrap">
          {onSendNow && (
            <IconAction
              label={t("PersonalCoach.Waiting.SendNow")}
              size="sm"
              variant="subtle"
              color="gray"
              onClick={onSendNow}
              data-testid="personal-coach-waiting-send-now"
            >
              <ArrowUp size="0.875rem" aria-hidden />
            </IconAction>
          )}
          <IconAction
            label={t("PersonalCoach.Waiting.Edit")}
            size="sm"
            variant="subtle"
            color="gray"
            onClick={onEdit}
            data-testid="personal-coach-waiting-edit"
          >
            <Pencil size="0.875rem" aria-hidden />
          </IconAction>
          <IconAction
            label={t("PersonalCoach.Waiting.Remove")}
            size="sm"
            variant="subtle"
            color="gray"
            onClick={onRemove}
            data-testid="personal-coach-waiting-remove"
          >
            <X size="0.875rem" aria-hidden />
          </IconAction>
        </Group>
      </Group>
    </div>
  );
}

/** The text of the question the answer at `index` replies to. */
function questionText(messages: readonly PersonalMessage[], index: number): string | null {
  const question = questionBefore(messages, index);
  return question?.role === "user" ? question.text : null;
}

function PersonalTranscript({
  conversationId,
  messages,
  running,
  waiting,
  onSendWaitingNow,
  onEditWaiting,
  onRemoveWaiting,
  boardStore,
  links,
  onOpenChange,
  onChangeUndone,
  onRetryChanges,
  onReviewProposal,
  onShowCalendar,
}: {
  conversationId: string;
  messages: readonly PersonalMessage[];
  running: PersonalRunningTurn | null;
  waiting: PersonalWaitingQuestion | null;
  onSendWaitingNow?: () => void;
  onEditWaiting: () => void;
  onRemoveWaiting: () => void;
  boardStore: TreeStore | null;
  links: AnswerLinks;
  onOpenChange: (change: CoachChangeRecord) => void;
  onChangeUndone: () => void;
  onRetryChanges: (messageId: string, turnId: string) => void;
  onReviewProposal: (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) => void;
  onShowCalendar: (day: string) => void;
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
            testId="personal-coach-question"
          />
        ) : (
          <Answer
            key={message.id}
            message={message}
            question={questionText(messages, index)}
            newest={index === messages.length - 1 && !running}
            conversationId={conversationId}
            boardStore={boardStore}
            links={links}
            onOpenChange={onOpenChange}
            onChangeUndone={onChangeUndone}
            onRetryChanges={onRetryChanges}
            onReviewProposal={onReviewProposal}
            onShowCalendar={onShowCalendar}
          />
        ),
      )}
      {running && !running.orphaned && (
        <Running turn={running} boardStore={boardStore} links={links} />
      )}
      {waiting && (
        <WaitingQuestion
          waiting={waiting}
          onSendNow={onSendWaitingNow}
          onEdit={onEditWaiting}
          onRemove={onRemoveWaiting}
        />
      )}
    </>
  );
}

/**
 * The personal Coach's conversation body (C6). Makes no layout assumptions about the dock that
 * wraps it; the composer's draft and its pictures live in window state
 * (`personalDraftAtom`, `personalAttachmentsAtom`).
 */
function PersonalCoachPanel({
  openSettings,
  onPageOpened,
  board,
  openEngines,
}: PersonalCoachPanelProps) {
  const { t } = useTranslation();
  const errors = usePersonalCoachErrorMessages();
  const navigate = useNavigate();
  const openCoachPage = useCallback(
    (options: { to: "/coach"; search: CoachSearch }) => {
      void navigate(options);
      onPageOpened?.();
    },
    [navigate, onPageOpened],
  );
  const { open: openGame, openLinkedRepertoire, openingKey } = useOpenReviewedGame();
  const { open: openPuzzle, openingKey: openingPuzzle } = useOpenRecordedPuzzle();
  const renderLink = useCallback<RenderLink>(
    (target, key) => {
      switch (target.type) {
        case "puzzle":
          return (
            <PersonalCoachPuzzleLink
              key={key}
              puzzle={target.puzzle}
              opening={openingPuzzle === puzzleLinkKey(target.puzzle)}
              onOpen={(puzzle) => void openPuzzle(puzzle)}
            />
          );
        case "repertoire":
          return (
            <PersonalCoachRepertoireLink
              key={key}
              link={target.link}
              opening={openingKey === repertoireLinkKey(target.link)}
              onOpen={(link, background) => void openLinkedRepertoire(link, { background })}
            />
          );
        case "studio":
          return (
            <PersonalCoachStudioLink key={key} link={target.link} onPageOpened={onPageOpened} />
          );
        case "game":
          return (
            <PersonalCoachGameLink
              key={key}
              game={target.game}
              opening={openingKey === reviewedGameKey(target.game)}
              onOpen={(link, background) => void openGame(gameLinkTarget(link), { background })}
            />
          );
      }
    },
    [onPageOpened, openGame, openLinkedRepertoire, openingKey, openPuzzle, openingPuzzle],
  );
  const boardTab = board?.tab;
  const games = useAnswerGames(boardTab, openGame);
  const links = useMemo<AnswerLinks>(
    () => ({ renderLink, tab: boardTab, games }),
    [renderLink, boardTab, games],
  );
  const atoms = useAtomStore();

  const conversation = useAtomValue(personalConversationAtom);
  const running = useAtomValue(personalRunningTurnAtom);
  const waiting = useAtomValue(personalWaitingQuestionAtom);
  const returnedPictures = useAtomValue(personalReturnedPicturesAtom);
  const [waitRefusal, setWaitRefusal] = useState<WaitingQuestionRefusal | null>(null);
  const setupCheck = useAtomValue(personalSetupCheckAtom);
  const [setupCardDismissed, setSetupCardDismissed] = useAtom(personalCoachSetupCardDismissedAtom);
  const [draft, setDraft] = useAtom(personalDraftAtom);
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const isNoticeChanged = useAtomValue(isPersonalCoachNoticeChangedAtom);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const saveError = useAtomValue(savedConversationSaveErrorAtom);

  // A plan or an assessment needs the model's full reasoning (step 19, D); an explicit choice wins.
  const modelSelection = useAiModelSelection({ defaultEffort: PERSONAL_COACH_DEFAULT_EFFORT });
  const { connectionsState, reloadConnections, connections, chosen, connection } = modelSelection;

  const { messages } = conversation;
  useCoachReading(conversation.id, messages);
  const coachReading = useAtomValue(coachReadingAtom);
  const reading = messages.some((message) => message.id === coachReading?.messageId)
    ? coachReading
    : null;
  const attachments = useChatAttachments(personalConversationAtom, personalAttachmentsAtom);
  const questionInput = useRef<HTMLTextAreaElement | null>(null);
  const voice = useCoachVoiceInput({
    draft,
    setDraft,
    inputRef: questionInput,
    conversationId: conversation.id,
  });
  const shownTurn = running && !running.orphaned ? running : null;

  const last = messages.at(-1);
  const signInEnded = last?.role === "assistant" && last.error === "signInAgain" ? last.id : null;
  useEffect(() => {
    if (signInEnded) void reloadConnections();
  }, [signInEnded, reloadConnections]);

  const handleOpenChange = useCallback(
    (change: CoachChangeRecord) => {
      // The profile, the Coach's notes, and procedures share the Profile section (step 21), each on
      // its own tab.
      if (
        change.entryKind === "profile" ||
        change.entryKind === "coachNote" ||
        change.entryKind === "procedure"
      ) {
        atoms.set(coachSectionAtom, "profile");
        atoms.set(
          coachProfileViewAtom,
          coachProfileViewOfChange({ entryKind: change.entryKind, entryId: change.entryId }),
        );
        if (
          (change.entryKind === "coachNote" || change.entryKind === "procedure") &&
          change.action === "archived" &&
          !change.undone
        ) {
          atoms.set(coachNotebookShowArchivedAtom, true);
        }
        atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
        openCoachPage({ to: "/coach", search: coachRouteSearch("profile") });
        return;
      }
      // The training side (area 3) opens its tab or the Calendar on the item's day.
      if (openTrainingChange(atoms, openCoachPage, change)) return;
      // The kinds of mistake belong to the game notes' tab.
      const kind = change.entryKind === "mistakeKind" ? "gameNote" : change.entryKind;
      // A change in a game, a puzzle's note or a kept move has no page of its own (no Open on its line); the
      // training kinds were opened above.
      if (
        isInGameStore(kind) ||
        kind === "material" ||
        kind === "plan" ||
        kind === "review" ||
        kind === "task" ||
        kind === "event" ||
        kind === "sessionNote" ||
        kind === "puzzleNote" ||
        kind === "keptMove"
      ) {
        return;
      }
      atoms.set(coachSectionAtom, "notebook");
      atoms.set(coachNotebookKindAtom, kind);
      // A game note opens itself in the Game notes tab (area 1).
      if (change.entryKind === "gameNote" && !change.undone) {
        atoms.set(coachGameNoteOpenRequestAtom, change.entryId);
      }
      if (change.action === "archived" && !change.undone) {
        atoms.set(coachNotebookShowArchivedAtom, true);
      }
      atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
      openCoachPage({
        to: "/coach",
        search: coachRouteSearch("notebook", kind),
      });
    },
    [atoms, openCoachPage],
  );

  const handleChangeUndone = useCallback(() => refreshAfterCoachUndo(atoms), [atoms]);

  const handleRetryChanges = useCallback(
    (messageId: string, turnId: string) => {
      void loadPersonalTurnChanges(atoms, messageId, turnId);
    },
    [atoms],
  );

  const handleReviewProposal = useCallback(
    (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) =>
      openPlanProposalReview(atoms, openCoachPage, proposal, loadedPlan),
    [atoms, openCoachPage],
  );

  const handleShowCalendar = useCallback(
    (day: string) => openTrainingCalendarDay(atoms, openCoachPage, day),
    [atoms, openCoachPage],
  );

  // Without an engine the Coach does not see the board: a question goes out as from any page.
  // While the engine list loads (`undefined`) it waits, so none loses its board by accident.
  const noEngine = board !== undefined && board.engine === null;
  const {
    connectionAccepted,
    ready,
    needsNotice,
    send: sendMessageText,
    wait: waitWithQuestion,
  } = usePersonalCoachSend(modelSelection, noEngine ? undefined : board);
  // The connection a question was sent for before it accepted the notice: the question goes out
  // once that connection accepted it, and is dropped (kept in the composer) for any other outcome.
  const [sendAfterNotice, setSendAfterNotice] = useState<string | null>(null);

  // A waiting question given back to the composer brings its pictures; one panel takes them. A
  // layout effect, so it runs before the attachments' own give-back of a failed question.
  const restorePictures = attachments.restore;
  useLayoutEffect(() => {
    if (!returnedPictures) return;
    const pictures = atoms.get(personalReturnedPicturesAtom);
    if (!pictures) return;
    atoms.set(personalReturnedPicturesAtom, null);
    restorePictures(pictures);
  }, [atoms, restorePictures, returnedPictures]);

  // A refusal speaks of the question waiting then; once it has gone out or come back, it is over.
  useEffect(() => {
    if (!waiting) setWaitRefusal(null);
  }, [waiting]);

  const editWaiting = useCallback(() => {
    setWaitRefusal(null);
    return returnWaitingQuestion(atoms);
  }, [atoms]);
  const removeWaiting = useCallback(() => {
    setWaitRefusal(null);
    takeWaitingQuestion(atoms);
  }, [atoms]);
  // Stopping the answer sends what waits for it (2026-12-22), so Stop, Escape, "Send now" and
  // Enter in the empty field are one action.
  const stopAnswer = useCallback(() => {
    stopPersonalCoachTurn(atoms);
    // The pressed button goes away; the question field keeps the keyboard.
    questionInput.current?.focus();
  }, [atoms]);
  const sendWaitingNow = running && !running.stopping && waiting ? stopAnswer : undefined;
  const stopOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!running || running.stopping) return;
    if (!isPlainEscape(event.nativeEvent) || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    // React also reports keys from dialogs and drop-downs opened here; they keep their Escape, as
    // does an open list whose field holds the focus.
    if (!event.currentTarget.contains(target)) return;
    if (target.closest('[aria-haspopup][aria-expanded="true"]')) return;
    // Escape first ends the reading of an answer (useCoachReading), and a recording is not lost.
    if (atoms.get(coachReadingAtom) || voice.control.active) return;
    event.preventDefault();
    stopAnswer();
  };
  useEffect(() => {
    if (!connectionAccepted) return;
    void checkPersonalCoachSetup(atoms);
  }, [atoms, connectionAccepted]);

  // A request from a page (the debrief here; the pattern review and the reviews in the dock) starts
  // through one procedure that holds the composer while it gets what the request needs (K5).
  const blocker = startBlocker({
    selection: modelSelection,
    connectionAccepted,
    board,
    running: Boolean(running),
  });
  const start = useStartProcedure({ blocker, connection });
  // A Review panel request waits for the connection and model lists; at the board the engine list
  // must have loaded too, so a loading list never reads as "no engine".
  const requestsSettled =
    (!board || board.engine !== undefined) &&
    connectionsState.status !== "loading" &&
    modelSelection.modelsSettled;

  const question = draft.trim();
  const asksSomething = question !== "" || attachments.pictures.length > 0;
  const { problem } = modelSelection;
  const missingChoice = problem ? null : aiSelectionHint(modelSelection, errors, t);

  // The board as it was when Send was pressed, for a question that waits for the connection: the
  // player may step on meanwhile.
  const heldBoard = useRef<PersonalBoardSend | null>(null);
  // The same board while the notice is open for such a question.
  const noticeBoard = useRef<PersonalBoardSend | undefined>(undefined);
  const sending = useSendWhenConnected({
    selection: modelSelection,
    question: {
      conversation: conversation.id,
      text: draft,
      pictures: attachments.pictures,
      busy: attachments.busy,
    },
    ready: (ready || (needsNotice && !running)) && !start.starting,
    send: () => submit(heldBoard.current ?? undefined),
  });

  const submit = (boardSend?: PersonalBoardSend) => {
    if (sending.blocked && !start.starting && asksSomething) {
      if (sending.waiting) return;
      heldBoard.current = board ? personalBoardSend(atoms, board, false) : null;
      sending.holdOrChoose();
      return;
    }
    if (needsNotice && !running && !start.starting && asksSomething && chosen.connection) {
      noticeBoard.current = boardSend;
      setSendAfterNotice(chosen.connection.handle);
      setNoticeOpen(true);
      return;
    }
    if (!ready || start.starting || !asksSomething) return;
    // A clicked Send goes away or is disabled now; the question field keeps the keyboard.
    questionInput.current?.focus();
    // A new question ends a recording; sending it, or letting it wait, ends the reading of the
    // last answer.
    voice.cancel();
    const byVoice = voice.askedByVoice();
    const pictures = [...attachments.pictures];
    if (running) {
      const refusal = waitWithQuestion(
        question,
        pictures.length > 0 ? pictures : undefined,
        boardSend,
      );
      if (refusal === "notReady") return;
      setWaitRefusal(refusal);
      if (refusal !== null) return;
      if (byVoice) markAskedByVoice(atoms, question);
      setDraft("");
      attachments.clear();
      return;
    }
    setWaitRefusal(null);
    if (byVoice) markAskedByVoice(atoms, question);
    setDraft("");
    attachments.clear();
    sendMessageText(question, {
      ...(pictures.length > 0 ? { pictures } : {}),
      ...(boardSend ? { boardSend } : {}),
    });
  };

  const submitRef = useRef(submit);
  submitRef.current = submit;
  const chosenHandle = chosen.connection?.handle ?? null;
  // A notice open for one connection closes when another is chosen.
  useEffect(() => {
    setNoticeOpen(false);
  }, [chosenHandle]);
  useEffect(() => {
    if (sendAfterNotice === null) return;
    // Another connection, or none, is chosen now: the question is not sent for it.
    if (chosenHandle !== sendAfterNotice) {
      setSendAfterNotice(null);
      setNoticeOpen(false);
      return;
    }
    if (!connectionAccepted) return;
    setSendAfterNotice(null);
    // Accepted, but something else is missing now (a model, the engine): nothing is sent later.
    if (ready) submitRef.current(noticeBoard.current);
  }, [chosenHandle, connectionAccepted, ready, sendAfterNotice]);

  const canOfferSetup = setupCheck.status === "needsSetup" && ready && !running;
  const startSetup = () => sendMessageText(t("PersonalCoach.Setup.FirstMessage"));
  // The start card shows in the dock only; the board's Coach tab keeps the small button (U3).
  const inDock = board === undefined;
  const emptyContent = (
    <Stack gap="sm" className={coachClasses.empty} data-testid="personal-coach-empty">
      <Text c="dimmed">{t("PersonalCoach.Empty")}</Text>
      {canOfferSetup &&
        (inDock && !setupCardDismissed ? (
          <PersonalCoachSetupCard
            starting={start.starting}
            onStart={startSetup}
            onNotNow={() => setSetupCardDismissed(true)}
          />
        ) : (
          <div>
            <Button
              size="sm"
              variant={inDock ? "default" : "filled"}
              disabled={start.starting}
              onClick={startSetup}
              data-testid="personal-coach-setup-button"
            >
              {t("PersonalCoach.Setup.Button")}
            </Button>
          </div>
        ))}
      {setupCheck.status === "error" && (
        <Text size="xs" c="danger" data-testid="personal-coach-setup-error">
          {formatSetupError(t, setupCheck.code)}
        </Text>
      )}
    </Stack>
  );

  return (
    <AiConnectionGate
      connectionsState={connectionsState}
      readyConnections={connections}
      errors={errors}
      noConnectionText={t("PersonalCoach.NoConnection")}
      onReload={() => void reloadConnections()}
      onOpenSettings={() => {
        void openSettings();
        onPageOpened?.();
      }}
    >
      <ChatDropArea attachments={attachments}>
        <div
          className={coachClasses.panel}
          data-testid="personal-coach-body"
          onKeyDown={stopOnEscape}
        >
          <AiTranscriptFrame
            conversationId={conversation.id}
            isEmpty={messages.length === 0 && !shownTurn && !waiting}
            emptyContent={emptyContent}
            newestMessageId={messages.at(-1)?.id}
            asked={waiting?.request.asked ?? shownTurn?.asked}
            reading={reading}
          >
            <PersonalTranscript
              conversationId={conversation.id}
              messages={messages}
              running={shownTurn}
              waiting={waiting}
              onSendWaitingNow={sendWaitingNow}
              onEditWaiting={editWaiting}
              onRemoveWaiting={removeWaiting}
              boardStore={board?.tree ?? null}
              links={links}
              onOpenChange={handleOpenChange}
              onChangeUndone={handleChangeUndone}
              onRetryChanges={handleRetryChanges}
              onReviewProposal={handleReviewProposal}
              onShowCalendar={handleShowCalendar}
            />
          </AiTranscriptFrame>
          <CoachJobLine className={coachClasses.readingOffer} />
          <RepertoireCheckLine className={coachClasses.readingOffer} />
          <CoachVoiceOffer className={coachClasses.readingOffer} />
          {reading && <CoachReadingBar reading={reading} />}
          {(start.starting || start.notice) && (
            <Text
              size="xs"
              c={start.notice ? "danger" : "dimmed"}
              px="sm"
              pt={4}
              role="status"
              data-testid="personal-coach-start-status"
            >
              {start.notice ?? t("PersonalCoach.Start.Preparing")}
            </Text>
          )}
          {start.notice && blocker === "noticeNotAccepted" && (
            <Group px="sm" pt={4}>
              <Button
                size="xs"
                variant="default"
                onClick={() => setNoticeOpen(true)}
                data-testid="personal-coach-start-notice"
              >
                {t("PersonalCoach.ShowNotice")}
              </Button>
            </Group>
          )}
          {chosen.connection &&
            !connectionAccepted &&
            isNoticeChanged(chosen.connection.handle) && (
              <Text size="xs" c="dimmed" px="sm" pt={4} data-testid="personal-coach-notice-changed">
                {t("PersonalCoach.Intro.Changed.Body", { provider: chosen.connection.label })}
              </Text>
            )}
          {saveError && (
            <Text
              size="xs"
              c="danger"
              px="sm"
              pt={4}
              role="status"
              data-testid="personal-coach-save-failed"
            >
              {t("PersonalCoach.SaveFailed")}
            </Text>
          )}
          {waitRefusal && (
            <Text
              size="xs"
              c="danger"
              px="sm"
              pt={4}
              role="status"
              data-testid="personal-coach-waiting-refused"
            >
              {waitRefusal === "tooLong"
                ? t("PersonalCoach.Waiting.TooLong")
                : t("PersonalCoach.Waiting.TooManyPictures", { max: MAX_CHAT_PICTURES })}
            </Text>
          )}
          {noEngine && (
            <Group px="sm" pt={4} gap="xs" data-testid="personal-coach-no-engine">
              <Text size="xs" c="dimmed">
                {t("Coach.NoEngine")}
              </Text>
              <Button size="xs" variant="default" onClick={openEngines}>
                {t("Coach.OpenEngines")}
              </Button>
            </Group>
          )}
          <AiComposer
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={() => submit()}
            onStop={stopAnswer}
            running={Boolean(running)}
            stopping={running?.stopping ?? false}
            canSend={
              (ready || (needsNotice && !running) || sending.blocked) &&
              !sending.waiting &&
              !start.starting &&
              asksSomething
            }
            sendWhileRunning
            onRecall={editWaiting}
            onSendNow={sendWaitingNow}
            placeholder={t("PersonalCoach.Ask")}
            ariaLabel={t("PersonalCoach.Ask")}
            missingChoice={missingChoice}
            problem={problem && errors[problem]}
            connecting={sending.waiting}
            onReconnect={modelSelection.reconnect}
            attachments={attachments}
            voiceInput={voice.control}
            inputRef={questionInput}
            controls={
              <AiModelControls
                state={modelSelection}
                errors={errors}
                menu={sending.menu}
                newConversationDisabled={messages.length === 0 && !running}
                onNewConversation={() => startNewPersonalConversation(atoms)}
                conversations={<SavedConversationsMenu />}
              />
            }
          />
          {board && (
            <BoardCoachRequests
              board={board}
              settled={requestsSettled}
              blocker={blocker}
              send={sendMessageText}
              wait={waitWithQuestion}
              reportWaitRefusal={setWaitRefusal}
              reportBlocker={start.reportBlocker}
              begin={start.begin}
              reportNotReadyInTime={start.reportNotReadyInTime}
            />
          )}
          {!board && (
            <CoachPageStartRequests
              settled={requestsSettled}
              blocker={blocker}
              send={sendMessageText}
              begin={start.begin}
              reportNotReadyInTime={start.reportNotReadyInTime}
            />
          )}
          {start.question && <StartQuestionModal onAnswer={start.question} />}
          {noticeOpen && chosen.connection && (
            <PersonalCoachNoticeModal
              provider={chosen.connection.label}
              onCancel={() => {
                setNoticeOpen(false);
                setSendAfterNotice(null);
              }}
              onAccept={() => {
                if (!chosen.connection) return;
                setAccepted(withPersonalCoachNoticeAccepted(accepted, chosen.connection.handle));
                setNoticeOpen(false);
              }}
            />
          )}
        </div>
      </ChatDropArea>
    </AiConnectionGate>
  );
}

export default PersonalCoachPanel;
