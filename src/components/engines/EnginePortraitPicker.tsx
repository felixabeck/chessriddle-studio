import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import type { Engine } from "@/utils/engines";
import EnginePortrait from "./EnginePortrait";

/** An engine's picture in its settings; clicking it, or `children` while there is none, picks one. */
export function EnginePortraitPicker({
  engine,
  onSelect,
  children,
}: {
  engine: Engine;
  onSelect: () => void;
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const label = t("Engines.Settings.SelectImage");
  return (
    <EnginePortrait
      engine={engine}
      imageProps={{ mah: "10rem", maw: "100%", fit: "contain" }}
      selectImage={{ label, onClick: onSelect }}
      fallback={
        <IconAction
          label={label}
          size="10rem"
          variant="subtle"
          styles={{ root: { border: "1px dashed" } }}
          onClick={onSelect}
        >
          {children}
        </IconAction>
      }
    />
  );
}
