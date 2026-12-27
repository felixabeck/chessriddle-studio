import {
  Button,
  Group,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { makeUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { OpeningFilter, TrainingOpening } from "@/bindings";
import { MoveEntryBoard } from "@/components/common/MoveEntryBoard";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useOpeningLookup } from "@/hooks/useOpeningName";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { lastMoveSquares } from "@/utils/chessops";
import {
  mainVariations,
  type OpeningEntry,
  openingEntry,
  openingsNamed,
  sameOpening,
  searchOpenings,
} from "@/utils/trainingOpenings";
import { numberedMove } from "@/utils/trainingVisualization";
import { uciLineTree, uciPosition } from "@/utils/uciLine";
import classes from "./OpeningChoice.module.css";
import { trainingErrorMessage } from "./TrainingError";

type View = "popular" | "alphabetical" | "moves";

/** The board's edge in pixels at the default text size: the popover fits a normal window. */
const BOARD_SIZE = 240;

/** What the opening picker opens: the openings by name, or a board for their moves. */
export default function OpeningChoice({
  chosen,
  onChoose,
}: {
  chosen: OpeningFilter | null;
  onChoose: (opening: OpeningFilter | null) => void;
}) {
  const { t } = useTranslation();
  const { openings, openingsError } = useSyncExternalStore(
    trainingSettings.subscribe,
    trainingSettings.get,
  );
  const [view, setView] = useState<View>("popular");
  if (openingsError)
    return (
      <Stack gap="sm" align="flex-start">
        <Text size="sm" role="alert">
          {trainingErrorMessage(openingsError, t)}
        </Text>
        <Button size="xs" variant="default" onClick={() => void trainingSettings.loadOpenings()}>
          {t("Training.Retry")}
        </Button>
      </Stack>
    );
  if (!openings)
    return (
      <Text size="sm" c="dimmed" role="status">
        {t("Common.Loading")}
      </Text>
    );
  return (
    <Stack gap="sm">
      <SegmentedControl
        size="xs"
        fullWidth
        value={view}
        onChange={(next) => setView(next as View)}
        aria-label={t("Training.Opening.Label")}
        data={[
          { value: "popular", label: t("Training.Opening.Popular") },
          { value: "alphabetical", label: t("Training.Opening.Alphabetical") },
          { value: "moves", label: t("Training.Opening.ByMoves") },
        ]}
      />
      {view === "moves" ? (
        <OpeningByMoves openings={openings} chosen={chosen} onChoose={onChoose} />
      ) : (
        <OpeningByName
          openings={openings}
          popular={view === "popular"}
          chosen={chosen}
          onChoose={onChoose}
        />
      )}
    </Stack>
  );
}

const openingKey = ({ opening, variation }: OpeningFilter) => `${opening} ${variation}`;

type ChoiceProps = {
  openings: TrainingOpening[];
  chosen: OpeningFilter | null;
  onChoose: (opening: OpeningFilter | null) => void;
};

function OpeningByName({
  openings,
  popular,
  chosen,
  onChoose,
}: ChoiceProps & { popular: boolean }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [inside, setInside] = useState<TrainingOpening | null>(null);
  const searching = query.trim() !== "";
  const found = searching ? searchOpenings(openings, query) : [];
  const listed = popular
    ? openings.filter((opening) => opening.popular).sort((a, b) => b.count - a.count)
    : openings.toSorted((a, b) => a.name.localeCompare(b.name));
  const row = (entry: OpeningEntry, name = entry.name) => (
    <OpeningRow
      key={openingKey(entry.filter)}
      name={name}
      count={entry.count}
      chosen={sameOpening(entry.filter, chosen)}
      onClick={() => onChoose(entry.filter)}
    />
  );
  return (
    <>
      <TextInput
        size="xs"
        data-autofocus
        aria-label={t("Training.Opening.Search")}
        placeholder={t("Training.Opening.Search")}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {!searching && inside && (
        <Button
          size="compact-xs"
          variant="subtle"
          className={classes.back}
          leftSection={<ChevronLeft size={14} aria-hidden />}
          onClick={() => setInside(null)}
        >
          {t("Training.Opening.Back")}
        </Button>
      )}
      <ScrollArea.Autosize
        // Another list starts at its top.
        key={searching ? "search" : (inside?.key ?? "openings")}
        mah={280}
        type="auto"
        offsetScrollbars
      >
        {searching ? (
          <>
            {found.map((entry) => row(entry))}
            {found.length === 0 && (
              <Text size="sm" c="dimmed" role="status">
                {t("Training.Opening.NoneFound")}
              </Text>
            )}
          </>
        ) : inside ? (
          <>
            {row(openingEntry(inside), `${inside.name}: ${t("Training.Opening.AllVariations")}`)}
            {/* What a variation divides into is found by its name or its moves. */}
            {mainVariations(inside)
              .toSorted((a, b) => a.name.localeCompare(b.name))
              .map(({ key, name, count }) =>
                row({ filter: { opening: inside.key, variation: key }, name, count }),
              )}
          </>
        ) : (
          <>
            <OpeningRow
              name={t("Training.Opening.All")}
              chosen={chosen === null}
              onClick={() => onChoose(null)}
            />
            {listed.map((opening) => (
              <OpeningRow
                key={opening.key}
                name={opening.name}
                count={opening.count}
                chosen={chosen?.opening === opening.key}
                opens={opening.variations.length > 0}
                onClick={() =>
                  opening.variations.length > 0
                    ? setInside(opening)
                    : onChoose({ opening: opening.key, variation: null })
                }
              />
            ))}
          </>
        )}
      </ScrollArea.Autosize>
    </>
  );
}

/** Moves played on a board; Studio names their opening as it does for a game. */
function OpeningByMoves({ openings, chosen, onChoose }: ChoiceProps) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const [moves, setMoves] = useState<string[]>([]);
  const { root, path, nodes } = useMemo(() => {
    const root = uciLineTree(INITIAL_FEN, moves, "white").root;
    const nodes = [];
    for (let node = root.children[0]; node; node = node.children[0]) nodes.push(node);
    return { root, path: nodes.map(() => 0), nodes };
  }, [moves]);
  const last = nodes.at(-1);
  const fen = last?.fen ?? root.fen;
  const { name, settled } = useOpeningLookup(root, path);
  const matches = moves.length > 0 && name ? openingsNamed(openings, name) : [];
  return (
    <Stack gap="xs" align="center">
      <MoveEntryBoard
        position={uciPosition(fen)}
        fen={fen}
        orientation="white"
        lastMove={last && lastMoveSquares(last)}
        scaledSize={BOARD_SIZE}
        canPlay
        onMove={(move) => {
          setMoves([...moves, makeUci(move)]);
          return true;
        }}
      />
      <Group gap="xs" wrap="nowrap" w="100%">
        <Text size="xs" className={classes.moves} data-training-opening-moves>
          {nodes
            .map(({ san }, index) => {
              const move = formatSan(san!);
              return index % 2 === 0 ? numberedMove(index + 1, move) : move;
            })
            .join(" ")}
        </Text>
        <Button
          size="compact-xs"
          variant="default"
          disabled={moves.length === 0}
          onClick={() => setMoves(moves.slice(0, -1))}
        >
          {t("Common.Undo")}
        </Button>
        <Button
          size="compact-xs"
          variant="subtle"
          disabled={moves.length === 0}
          onClick={() => setMoves([])}
        >
          {t("Common.Reset")}
        </Button>
      </Group>
      <ScrollArea.Autosize mah={120} w="100%" type="auto" offsetScrollbars>
        {matches.map((entry) => (
          <OpeningRow
            key={openingKey(entry.filter)}
            name={entry.name}
            count={entry.count}
            chosen={sameOpening(entry.filter, chosen)}
            onClick={() => onChoose(entry.filter)}
          />
        ))}
        {matches.length === 0 && (moves.length === 0 || settled) && (
          <Text size="sm" c="dimmed" role="status">
            {moves.length === 0
              ? t("Training.Opening.PlayMoves")
              : t("Training.Opening.NoneForMoves")}
          </Text>
        )}
      </ScrollArea.Autosize>
    </Stack>
  );
}

function OpeningRow({
  name,
  count,
  chosen,
  opens = false,
  onClick,
}: {
  name: string;
  count?: number;
  chosen: boolean;
  /** The row leads to the opening's variations instead of choosing it. */
  opens?: boolean;
  onClick: () => void;
}) {
  const { i18n } = useTranslation();
  return (
    <UnstyledButton
      className={classes.row}
      aria-pressed={opens ? undefined : chosen}
      data-chosen={chosen || undefined}
      onClick={onClick}
    >
      <Text component="span" size="sm" className={classes.name}>
        {name}
      </Text>
      {count !== undefined && (
        <Text component="span" size="xs" c="dimmed" className={classes.count}>
          {new Intl.NumberFormat(i18n.language).format(count)}
        </Text>
      )}
      {opens && <ChevronRight size={14} className={classes.opens} aria-hidden />}
    </UnstyledButton>
  );
}
