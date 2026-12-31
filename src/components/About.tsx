import { Anchor, Loader, Text } from "@mantine/core";
import AppModal from "./common/AppModal";
import ExternalLink from "./common/ExternalLink";
import { getTauriVersion, getVersion } from "@/platform/native";
import { arch, osType, OSVersion } from "@/platform/native";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { PRODUCT_NAME, REPOSITORY_URL } from "@/utils/product.json";

// The text has over 23,000 lines. Chromium needs seconds to lay it out as one text node, and the
// window is frozen meanwhile, so it is shown in blocks that are laid out only near the visible part.
const LICENSE_BLOCK_LINES = 100;

function splitIntoBlocks(text: string): string[] {
  // Each line keeps its line break, or an empty line at the end of a block would not be shown.
  const lines = text.split(/(?<=\n)/);
  const blocks: string[] = [];
  for (let start = 0; start < lines.length; start += LICENSE_BLOCK_LINES) {
    blocks.push(lines.slice(start, start + LICENSE_BLOCK_LINES).join(""));
  }
  return blocks;
}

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
  const [licenseBlocks, setLicenseBlocks] = useState<string[] | null>(null);

  const licensesShown = opened && licensesOpened;

  useEffect(() => {
    if (!licensesShown) return;
    let active = true;
    async function load() {
      try {
        const { default: text } = await import("../../THIRD-PARTY-NOTICES.txt?raw");
        if (active) setLicenseBlocks(splitIntoBlocks(text));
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
        {licenseBlocks === null ? (
          <Loader />
        ) : (
          licenseBlocks.map((block, index) => (
            <Text
              key={index}
              component="pre"
              size="xs"
              ff="monospace"
              m={0}
              style={{
                whiteSpace: "pre-wrap",
                // contentVisibility clips what runs over the edge, so a long address has to wrap.
                overflowWrap: "anywhere",
                contentVisibility: "auto",
                containIntrinsicHeight: `auto ${LICENSE_BLOCK_LINES}lh`,
              }}
            >
              {block}
            </Text>
          ))
        )}
      </AppModal>
    </AppModal>
  );
}

export default AboutModal;
