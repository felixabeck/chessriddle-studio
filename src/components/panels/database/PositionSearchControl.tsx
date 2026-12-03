import { useTabAtom } from "@/state/tabScope";
import { useAtomValue } from "jotai";
import { Search } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { IconAction } from "@/components/common/IconAction";
import { localOptionsFamily } from "@/state/atoms";
import PositionSearchEditor from "./options/PositionSearchEditor";

/**
 * Opens the position search shared by every local source. Its tooltip names the match mode, and
 * a partial search highlights it, because partial is the only mode that narrows the numbers.
 */
function PositionSearchControl({ boardFen }: { boardFen: string }) {
  const { t } = useTranslation();
  const type = useAtomValue(useTabAtom(localOptionsFamily)).type;
  const [opened, setOpened] = useState(false);
  const partial = type === "partial";
  const mode = partial ? t("Board.Database.Local.Partial") : t("Board.Database.Local.Exact");
  return (
    <>
      <IconAction
        label={t("Board.Database.PositionMode", { mode })}
        variant={partial ? "filled" : "subtle"}
        color={partial ? "gold" : undefined}
        size="sm"
        pressed={partial}
        onClick={() => setOpened(true)}
      >
        <Search size="0.875rem" />
      </IconAction>
      <AppModal
        opened={opened}
        onClose={() => setOpened(false)}
        title={t("Board.Database.Local.Position")}
        size="auto"
      >
        <PositionSearchEditor boardFen={boardFen} />
      </AppModal>
    </>
  );
}

export default PositionSearchControl;
