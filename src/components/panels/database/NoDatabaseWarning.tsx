import { Text } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { Trans, useTranslation } from "react-i18next";

function NoDatabaseWarning() {
  const { t } = useTranslation();

  return (
    <>
      <Text>{t("Board.Database.NoReference1")}</Text>
      <Text>
        <Trans
          t={t}
          i18nKey="Board.Database.NoReferenceAction"
          components={{ libraryLink: <Link to="/library" /> }}
        />
      </Text>
    </>
  );
}

export default NoDatabaseWarning;
