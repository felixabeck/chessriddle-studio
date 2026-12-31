import { Anchor, Loader, Text } from "@mantine/core";
import AppModal from "./common/AppModal";
import ExternalLink from "./common/ExternalLink";
import { getTauriVersion, getVersion } from "@/platform/native";
import { arch, osType, OSVersion } from "@/platform/native";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { PRODUCT_NAME, REPOSITORY_URL } from "@/utils/product.json";

function AboutModal({
  opened,
  setOpened,
}: {
  opened: boolean;
  setOpened: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const { t } = useTranslation();
  const errorTitle = t("Common.Error");
  const [info, setInfo] = useState<{
    version: string;
    tauri: string;
    os: string;
    architecture: string;
    osVersion: string;
  } | null>(null);
  const [licensesOpened, setLicensesOpened] = useState(false);
  const [licenses, setLicenses] = useState<string | null>(null);

  const licensesShown = opened && licensesOpened;

  useEffect(() => {
    if (!licensesShown) return;
    let active = true;
    async function load() {
      try {
        const { default: text } = await import("../../THIRD-PARTY-NOTICES.txt?raw");
        if (active) setLicenses(text);
      } catch (error) {
        if (!active) return;
        setLicensesOpened(false);
        notifyUnlessCancelled(errorTitle, error);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [licensesShown, errorTitle]);

  function close() {
    setLicensesOpened(false);
    setOpened(false);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [os, version, tauri, architecture, osVersion] = await Promise.all([
          osType(),
          getVersion(),
          getTauriVersion(),
          arch(),
          OSVersion(),
        ]);
        if (active) setInfo({ version, tauri, os, architecture, osVersion });
      } catch (error) {
        if (active) notifyUnlessCancelled(errorTitle, error);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [errorTitle]);
  const unknown = t("Common.Unknown");
  return (
    <AppModal centered opened={opened} onClose={close} title={PRODUCT_NAME}>
      <Text>
        {t("Common.Version")}: {info?.version ?? unknown}
      </Text>
      <Text>
        {t("About.TauriVersion")}: {info?.tauri ?? unknown}
      </Text>
      <Text>
        {t("About.OperatingSystem")}:{" "}
        {info ? `${info.os} ${info.architecture} ${info.osVersion}` : unknown}
      </Text>

      <Text size="xs" c="dimmed">
        {t("About.ModificationNotice", { date: "2026-08-09" })}
      </Text>

      <br />

      <ExternalLink href={REPOSITORY_URL} style={{ overflowWrap: "anywhere" }}>
        {REPOSITORY_URL}
      </ExternalLink>

      <Anchor
        component="button"
        type="button"
        display="block"
        mt="md"
        ta="start"
        onClick={() => setLicensesOpened(true)}
      >
        {t("About.OpenSourceLicenses")}
      </Anchor>

      <AppModal
        opened={licensesShown}
        onClose={() => setLicensesOpened(false)}
        title={t("About.OpenSourceLicenses")}
        size="xl"
      >
        {licenses === null ? (
          <Loader />
        ) : (
          <Text component="pre" size="xs" ff="monospace" m={0} style={{ whiteSpace: "pre-wrap" }}>
            {licenses}
          </Text>
        )}
      </AppModal>
    </AppModal>
  );
}

export default AboutModal;
