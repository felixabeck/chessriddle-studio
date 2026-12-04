import { useTabAtom } from "@/state/tabScope";
import { Button, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { EMPTY_BOARD_FEN, makeFen, parseFen } from "chessops/fen";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { FreeBoardEditor } from "@/components/boards/FreeBoardEditor";
import { localOptionsFamily } from "@/state/atoms";

/** The tab's searched position and its exact or partial match mode, for every local source. */
function PositionSearchEditor({ boardFen }: { boardFen: string }) {
  const { t } = useTranslation();
  const [options, setOptions] = useAtom(useTabAtom(localOptionsFamily));

  const setSimilarStructure = async (fen: string) => {
    const setup = parseFen(fen).unwrap();
    for (const square of setup.board.pawn.complement()) {
      setup.board.take(square);
    }
    const fenResult = makeFen(setup);
    setOptions((q) => ({ ...q, type: "partial", fen: fenResult }));
  };

  return (
    <Stack pt="sm">
      <Stack gap={4}>
        <SegmentedControl
          aria-label={t("Board.Database.Local.Position")}
          data={[
            { value: "exact", label: t("Board.Database.Local.Exact") },
            { value: "partial", label: t("Board.Database.Local.Partial") },
          ]}
          value={options.type}
          onChange={(v) => setOptions({ ...options, type: v as "exact" | "partial" })}
        />
        <Text c="dimmed" fz="xs">
          {options.type === "partial"
            ? t("Board.Database.Local.Partial.Hint")
            : t("Board.Database.Local.Exact.Hint")}
        </Text>
      </Stack>

      <FreeBoardEditor
        fen={options.fen}
        onChange={(fen) => setOptions((q) => ({ ...q, fen }))}
        piecesHeight="30rem"
        belowBoard={
          <Group>
            <Button
              variant="default"
              onClick={() => {
                setOptions((q) => ({ ...q, type: "exact", fen: boardFen }));
              }}
            >
              {t("Board.Database.Local.CurrentPosition")}
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setSimilarStructure(boardFen);
              }}
            >
              {t("Board.Database.Local.SimilarStructure")}
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setOptions((q) => ({
                  ...q,
                  type: "partial",
                  fen: EMPTY_BOARD_FEN,
                }));
              }}
            >
              {t("Fen.Empty")}
            </Button>
          </Group>
        }
      />
    </Stack>
  );
}

export default PositionSearchEditor;
