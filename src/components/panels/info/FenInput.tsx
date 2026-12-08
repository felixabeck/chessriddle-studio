import { Button, Group, Select, Stack, Text } from "@mantine/core";
import type { Setup } from "chessops";
import { EMPTY_FEN, INITIAL_FEN, parseFen } from "chessops/fen";
import { memo, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { CastlingRightsControl } from "@/components/common/CastlingRightsControl";
import { swapMove } from "@/utils/chessops";
import FenSearch from "./FenSearch";

function FenInput({ currentFen }: { currentFen: string }) {
  const [setup, error] = useMemo(
    () =>
      parseFen(currentFen).unwrap(
        (v) => [v, null],
        (e) => [null, e],
      ),
    [currentFen],
  );

  if (!setup) {
    return <Text>{error.message}</Text>;
  }

  return <FenInputInner currentFen={currentFen} setup={setup} />;
}

function FenInputInner({ currentFen, setup }: { currentFen: string; setup: Setup }) {
  const { t } = useTranslation();

  const store = useContext(TreeStateContext)!;
  const setFen = useStore(store, (s) => s.setFen);

  return (
    <Stack gap="sm">
      <Group>
        <Stack style={{ flexGrow: 1 }}>
          <Text fw="bold">FEN</Text>
          <FenSearch currentFen={currentFen} />
          <Group>
            <Button variant="default" onClick={() => setFen(INITIAL_FEN)}>
              {t("Fen.Start")}
            </Button>
            <Button variant="default" onClick={() => setFen(EMPTY_FEN)}>
              {t("Fen.Empty")}
            </Button>
            <Select
              flex={1}
              allowDeselect={false}
              data={[
                { label: t("Fen.WhiteToMove"), value: "white" },
                { label: t("Fen.BlackToMove"), value: "black" },
              ]}
              value={setup?.turn || "white"}
              onChange={(value) => {
                if (setup) {
                  const newFen = swapMove(currentFen, value as "white" | "black");
                  setFen(newFen);
                }
              }}
            />
          </Group>
        </Stack>
        <CastlingRightsControl fen={currentFen} onChange={setFen} />
      </Group>
    </Stack>
  );
}

export default memo(FenInput);
