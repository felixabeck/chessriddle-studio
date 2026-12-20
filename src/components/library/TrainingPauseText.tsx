import { Text } from "@mantine/core";
import { CirclePause } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FilePauseState } from "@/utils/trainingPause";

/** "Paused" or "Partly paused" beside a repertoire whose training is paused; nothing otherwise. */
export function TrainingPauseText({ state }: { state: FilePauseState }) {
  const { t } = useTranslation();
  if (state !== "all" && state !== "partly") return null;
  return (
    <Text
      component="span"
      size="xs"
      c="dimmed"
      data-training-paused={state}
      data-tooltip={t("Files.TrainingPause.Hint", {
        defaultValue: "Left out of Train openings and opponent preparation",
      })}
      style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}
    >
      <CirclePause size={12} aria-hidden />
      {state === "all"
        ? t("Files.TrainingPause.Paused", { defaultValue: "Paused" })
        : t("Files.TrainingPause.PartlyPaused", { defaultValue: "Partly paused" })}
    </Text>
  );
}
