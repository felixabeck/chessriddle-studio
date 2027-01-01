import {
  Button,
  Checkbox,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  type SelectProps,
  SimpleGrid,
  Stack,
  Table,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  BishopRelation,
  CountRange,
  GamePattern,
  GamePatternPreset,
  SideMaterial,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import {
  completeGamePattern,
  type CompleteGamePattern,
  emptyGamePattern,
  hasPatternCondition,
  MAX_PAWN_COUNT,
  MAX_PATTERN_MOVES,
  MAX_PIECE_COUNT,
  movesToPlies,
  pliesToMoves,
  presetLabel,
} from "@/state/gamePatterns";
import classes from "./GamePatternEditor.module.css";
import { useGamePatternPresets } from "./GamePatternMenu";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS = [8, 7, 6, 5, 4, 3, 2, 1] as const;

/** What the brush paints on a square. */
type Brush = "whitePawn" | "blackPawn" | "noWhitePawn" | "noBlackPawn" | "noPawn" | "clear";

/** One square's conditions: a colour's pawn required there, or absent. */
type SquareMarks = {
  white: "required" | "forbidden" | null;
  black: "required" | "forbidden" | null;
};

const MATERIAL_ROLES = ["queens", "rooks", "bishops", "knights", "pawns"] as const;
type MaterialRole = (typeof MATERIAL_ROLES)[number];
const ROLE_GLYPHS: Record<MaterialRole, { white: string; black: string }> = {
  queens: { white: "♕", black: "♛" },
  rooks: { white: "♖", black: "♜" },
  bishops: { white: "♗", black: "♝" },
  knights: { white: "♘", black: "♞" },
  pawns: { white: "♙", black: "♟" },
};

/**
 * A Select whose list is in the page from its first focus on. Mantine otherwise mounts and positions
 * the list of a closed Select as well, which with the editor's twelve was most of the work of opening
 * it. Mounting a list only while it is open is too late for the arrow keys: the first press would
 * find no option to start from.
 */
function FocusMountedSelect(props: Omit<SelectProps, "comboboxProps" | "onFocus">) {
  const [listMounted, setListMounted] = useState(false);
  return (
    <Select
      {...props}
      comboboxProps={{ keepMounted: listMounted }}
      onFocus={() => setListMounted(true)}
    />
  );
}

function marksOf(pattern: CompleteGamePattern, square: string): SquareMarks {
  const mark = (constraint: CompleteGamePattern["whitePawns"]) =>
    constraint.required.includes(square)
      ? "required"
      : constraint.forbidden.includes(square)
        ? "forbidden"
        : null;
  return { white: mark(pattern.whitePawns), black: mark(pattern.blackPawns) };
}

/** `pattern` with `square` painted by `brush`; painting a square the same way again clears it. */
export function paintSquare(
  pattern: CompleteGamePattern,
  square: string,
  brush: Brush,
): CompleteGamePattern {
  const current = marksOf(pattern, square);
  let next: SquareMarks;
  switch (brush) {
    case "whitePawn":
      next =
        current.white === "required"
          ? { white: null, black: null }
          : { white: "required", black: null };
      break;
    case "blackPawn":
      next =
        current.black === "required"
          ? { white: null, black: null }
          : { white: null, black: "required" };
      break;
    case "noWhitePawn":
      next = {
        white: current.white === "forbidden" ? null : "forbidden",
        black: current.black === "required" ? "required" : current.black,
      };
      break;
    case "noBlackPawn":
      next = {
        white: current.white === "required" ? "required" : current.white,
        black: current.black === "forbidden" ? null : "forbidden",
      };
      break;
    case "noPawn":
      next =
        current.white === "forbidden" && current.black === "forbidden"
          ? { white: null, black: null }
          : { white: "forbidden", black: "forbidden" };
      break;
    case "clear":
      next = { white: null, black: null };
      break;
  }
  // A pawn on the first or last rank cannot exist; such a square only takes "no pawn".
  const backRank = square.endsWith("1") || square.endsWith("8");
  const place = (constraint: CompleteGamePattern["whitePawns"], mark: SquareMarks["white"]) => {
    const required = constraint.required.filter((entry) => entry !== square);
    const forbidden = constraint.forbidden.filter((entry) => entry !== square);
    if (mark === "required" && !backRank) required.push(square);
    if (mark === "forbidden") forbidden.push(square);
    return { required, forbidden };
  };
  return {
    ...pattern,
    whitePawns: place(pattern.whitePawns, next.white),
    blackPawns: place(pattern.blackPawns, next.black),
  };
}

function countValue(range: CountRange | null | undefined): string {
  return range == null ? "any" : String(range.min);
}

function withCount(side: SideMaterial, role: MaterialRole, value: string | null): SideMaterial {
  if (value === null || value === "any") {
    const { [role]: _removed, ...rest } = side;
    return rest;
  }
  const count = Number(value);
  return { ...side, [role]: { min: count, max: count } };
}

function SquareButton({
  square,
  marks,
  onPaint,
}: {
  square: string;
  marks: SquareMarks;
  onPaint: () => void;
}) {
  const { t } = useTranslation();
  const dark = (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1;
  const glyph = marks.white === "required" ? "♙" : marks.black === "required" ? "♟" : null;
  const crossed = marks.white === "forbidden" || marks.black === "forbidden";
  const description =
    marks.white === "required"
      ? t("Databases.Patterns.Square.WhitePawn")
      : marks.black === "required"
        ? t("Databases.Patterns.Square.BlackPawn")
        : marks.white === "forbidden" && marks.black === "forbidden"
          ? t("Databases.Patterns.Square.NoPawn")
          : marks.white === "forbidden"
            ? t("Databases.Patterns.Square.NoWhitePawn")
            : marks.black === "forbidden"
              ? t("Databases.Patterns.Square.NoBlackPawn")
              : t("Databases.Patterns.Square.Any");
  return (
    <UnstyledButton
      className={classes.square}
      data-dark={dark || undefined}
      aria-label={`${square}: ${description}`}
      onClick={onPaint}
    >
      {glyph && <span className={classes.pawn}>{glyph}</span>}
      {crossed && (
        <span
          className={classes.cross}
          data-colour={
            marks.white === "forbidden" && marks.black === "forbidden"
              ? "both"
              : marks.white === "forbidden"
                ? "white"
                : "black"
          }
          aria-hidden
        >
          ✕
        </span>
      )}
    </UnstyledButton>
  );
}

/**
 * The custom pattern editor: pawns painted on a board, each side's material, the bishops'
 * square colours, pawns on both wings, and how many moves all of it must hold.
 */
export function GamePatternEditor({
  opened,
  value,
  onApply,
  onClear,
  onClose,
}: {
  opened: boolean;
  value: GamePattern | null | undefined;
  onApply: (pattern: GamePattern) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const presets = useGamePatternPresets(opened);
  const [pattern, setPattern] = useState<CompleteGamePattern>(() =>
    value ? completeGamePattern(value) : emptyGamePattern(),
  );
  const [brush, setBrush] = useState<Brush>("whitePawn");
  const { changed, markFilled } = useFilledDraft(JSON.stringify(pattern));
  useEffect(() => {
    if (!opened) return;
    setPattern(value ? completeGamePattern(value) : emptyGamePattern());
    markFilled();
  }, [opened, value, markFilled]);
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "pattern-discard",
  });

  const loadable = (presets.data ?? []).filter((preset) => preset.pattern != null);
  const countChoices = (limit: number) => [
    "any",
    ...Array.from({ length: limit + 1 }, (_, count) => String(count)),
  ];
  const counts = countChoices(MAX_PIECE_COUNT);
  const pawnCounts = countChoices(MAX_PAWN_COUNT);

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        title={t("Databases.Patterns.Custom")}
        size="lg"
      >
        <Stack gap="md">
          <FocusMountedSelect
            label={t("Databases.Patterns.StartFromPreset")}
            placeholder={t("Common.PickValue")}
            error={presets.error ? t("Databases.Patterns.LoadFailed") : undefined}
            data={loadable.map((preset) => ({
              value: preset.id,
              label: presetLabel(t, preset.id),
            }))}
            value={null}
            onChange={(id) => {
              const preset = loadable.find((entry) => entry.id === (id as GamePatternPreset));
              if (preset?.pattern) setPattern(completeGamePattern(preset.pattern));
            }}
          />
          <Stack gap={6}>
            <Text size="sm" fw={500}>
              {t("Databases.Patterns.Pawns")}
            </Text>
            <SegmentedControl
              size="xs"
              value={brush}
              onChange={(next) => setBrush(next as Brush)}
              data={[
                { value: "whitePawn", label: t("Databases.Patterns.Brush.WhitePawn") },
                { value: "blackPawn", label: t("Databases.Patterns.Brush.BlackPawn") },
                { value: "noWhitePawn", label: t("Databases.Patterns.Brush.NoWhitePawn") },
                { value: "noBlackPawn", label: t("Databases.Patterns.Brush.NoBlackPawn") },
                { value: "noPawn", label: t("Databases.Patterns.Brush.NoPawn") },
                { value: "clear", label: t("Databases.Patterns.Brush.Clear") },
              ]}
              className={classes.brushes}
            />
            <div className={classes.board} role="group" aria-label={t("Databases.Patterns.Pawns")}>
              {RANKS.flatMap((rank) =>
                FILES.map((file) => {
                  const square = `${file}${rank}`;
                  return (
                    <SquareButton
                      key={square}
                      square={square}
                      marks={marksOf(pattern, square)}
                      onPaint={() => setPattern((current) => paintSquare(current, square, brush))}
                    />
                  );
                }),
              )}
            </div>
          </Stack>
          <Table withRowBorders={false} verticalSpacing={4} className={classes.material}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("Databases.Patterns.Material")}</Table.Th>
                {MATERIAL_ROLES.map((role) => (
                  <Table.Th key={role} className={classes.glyphHeader}>
                    {ROLE_GLYPHS[role].white}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(["white", "black"] as const).map((side) => (
                <Table.Tr key={side}>
                  <Table.Td>{side === "white" ? t("Fen.White") : t("Fen.Black")}</Table.Td>
                  {MATERIAL_ROLES.map((role) => (
                    <Table.Td key={role}>
                      <FocusMountedSelect
                        size="xs"
                        w="4.5rem"
                        aria-label={`${side === "white" ? t("Fen.White") : t("Fen.Black")} ${ROLE_GLYPHS[role][side]}`}
                        allowDeselect={false}
                        value={countValue(pattern[side][role])}
                        data={(role === "pawns" ? pawnCounts : counts).map((count) => ({
                          value: count,
                          label: count === "any" ? t("Databases.Patterns.AnyCount") : count,
                        }))}
                        onChange={(next) =>
                          setPattern((current) => ({
                            ...current,
                            [side]: withCount(current[side], role, next),
                          }))
                        }
                      />
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <SimpleGrid cols={2} spacing="md">
            <FocusMountedSelect
              label={t("Databases.Patterns.Bishops")}
              allowDeselect={false}
              value={pattern.bishops ?? "any"}
              data={[
                { value: "any", label: t("Databases.Patterns.AnyCount") },
                { value: "oppositeColoured", label: t("Databases.Patterns.OppositeColoured") },
                { value: "sameColoured", label: t("Databases.Patterns.SameColoured") },
              ]}
              onChange={(next) =>
                setPattern((current) => ({
                  ...current,
                  bishops: next === "any" || next === null ? null : (next as BishopRelation),
                }))
              }
            />
            <NumberInput
              label={t("Databases.Patterns.MinMoves")}
              min={1}
              max={MAX_PATTERN_MOVES}
              value={pliesToMoves(pattern.minPlies)}
              onChange={(next) =>
                setPattern((current) => ({
                  ...current,
                  minPlies: movesToPlies(typeof next === "number" ? next : 1),
                }))
              }
            />
          </SimpleGrid>
          <Checkbox
            label={t("Databases.Patterns.BothWings")}
            checked={pattern.pawnsOnBothWings}
            onChange={(event) =>
              setPattern((current) => ({
                ...current,
                pawnsOnBothWings: event.currentTarget.checked,
              }))
            }
          />
          <Group justify="space-between">
            <Button
              variant="subtle"
              onClick={() => {
                onClear();
                onClose();
              }}
            >
              {t("Databases.Patterns.Remove", { pattern: t("Databases.Patterns.Custom") })}
            </Button>
            <Group gap="xs">
              <Button variant="default" onClick={requestClose}>
                {t("Common.Cancel")}
              </Button>
              <Button
                disabled={!hasPatternCondition(pattern)}
                onClick={() => {
                  onApply(pattern);
                  onClose();
                }}
              >
                {t("Databases.Patterns.Apply")}
              </Button>
            </Group>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
