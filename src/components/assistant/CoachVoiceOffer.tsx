import { Box, Button, Group, Text } from "@mantine/core";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { runUnlessCancelled } from "@/components/files/notifyError";
import { useDownloadJob } from "@/hooks/downloadJobs";
import { isInstalled, speechProgressId } from "@/utils/coach/speechCatalog";
import { formatBytes } from "@/utils/format";
import {
  installOfferedVoice,
  takeOfferedVoice,
  type VoiceOffer,
  voiceOfferAtom,
} from "./coachReading";
import { useInstalledSpeech } from "./SpeechDownloads";
import { SpeechInstallButton, voiceName } from "./SpeechEntryRow";

/**
 * The voice the player picked: an installed one takes over at once, any other after its download,
 * which can be declined here. Until then the voice before it stays.
 */
export function CoachVoiceOffer({ className }: { className?: string }) {
  const store = useAtomStore();
  const offer = useAtomValue(voiceOfferAtom);
  const installed = useInstalledSpeech();
  const alreadyInstalled =
    offer !== null && !offer.installing && isInstalled(offer.voice, installed.data ?? []);

  // Installed before it was picked, or from the settings' list while it was offered.
  useEffect(() => {
    if (alreadyInstalled) takeOfferedVoice(store);
  }, [alreadyInstalled, store]);

  if (!offer || alreadyInstalled || installed.isLoading) return null;
  return (
    <OfferedDownload className={className} offer={offer} onInstalled={() => installed.mutate()} />
  );
}

function OfferedDownload({
  className,
  offer: { voice, current, installing },
  onInstalled,
}: {
  className?: string;
  offer: VoiceOffer;
  onInstalled: () => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const store = useAtomStore();
  const hasJob = useDownloadJob(speechProgressId(voice));
  const busy = installing || hasJob;

  return (
    <Box className={className} role="status" data-testid="coach-voice-offer">
      <Text size="xs" mb={6}>
        {t("CoachVoice.Offer", {
          voice: voiceName(t, voice),
          size: formatBytes(voice.size, i18n.language, 0),
        })}
      </Text>
      <Group gap="xs">
        <Box flex={busy ? 1 : undefined}>
          <SpeechInstallButton
            entry={voice}
            busy={busy}
            onInstall={() =>
              void runUnlessCancelled(
                t("Common.Error"),
                async () => {
                  await installOfferedVoice(store);
                  await onInstalled();
                },
                "files",
              )
            }
          />
        </Box>
        {!busy && (
          <Button size="xs" variant="default" onClick={() => store.set(voiceOfferAtom, null)}>
            {t("CoachVoice.KeepVoice", { name: current.name })}
          </Button>
        )}
      </Group>
    </Box>
  );
}
