import { Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";

/** The text of the "Coming from ChessBase?" guide; `selected` is a file Studio could not read. */
export default function ChessBaseGuideText({ selected }: { selected: boolean }) {
  const { t } = useTranslation();
  return (
    <Stack gap="md">
      {selected && <Text fw={500}>{t("ChessBaseGuide.Selected")}</Text>}
      <Text>{t("ChessBaseGuide.Intro")}</Text>
      <Stack component="ol" gap="sm" m={0} pl="lg">
        <Text component="li">
          {t("ChessBaseGuide.Step1", {
            importDatabase: t("Library.AddDatabase"),
            local: t("Common.Local"),
          })}
        </Text>
        <Text component="li">{t("ChessBaseGuide.Step2")}</Text>
        <Text component="li">
          {t("ChessBaseGuide.Step3", { convert: t("Databases.Add.Convert") })}
        </Text>
      </Stack>
      <Text fw={600}>{t("ChessBaseGuide.Tips")}</Text>
      <Stack component="ul" gap="sm" m={0} pl="lg">
        <Text component="li">{t("ChessBaseGuide.Tip1")}</Text>
        <Text component="li">{t("ChessBaseGuide.Tip2")}</Text>
        <Text component="li">{t("ChessBaseGuide.Tip3")}</Text>
        <Text component="li">{t("ChessBaseGuide.Tip4")}</Text>
      </Stack>
    </Stack>
  );
}
