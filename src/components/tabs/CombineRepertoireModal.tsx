import { Button, Checkbox, Stack, Text, TextInput } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { FileWorkspaceHandle } from "@/bindings";
import { useAbortableAction } from "@/hooks/useAbortableAction";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { tabsAtom } from "@/state/atoms";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import AppModal from "../common/AppModal";
import type { FileMetadata } from "../files/file";
import { repertoireFilesColor } from "../files/repertoireColor";
import { combineRepertoireFiles } from "./combineRepertoireFiles";
import { submitCreateRepertoireFromPgn } from "./createRepertoireFromPgn";
import { RepertoireColorControl } from "./RepertoireColorControl";

/**
 * "Combine into one repertoire…": lists a folder's repertoire files (not its subfolders), all
 * ticked, asks for a name and the colour, says that the originals stay unchanged and count twice
 * until removed, and runs the combine (O7). Mounted only while open.
 */
export default function CombineRepertoireModal({
  onClose,
  files,
  parent,
  folderName,
}: {
  onClose: () => void;
  /** The folder's repertoire files in Library order. */
  files: readonly FileMetadata[];
  /** The folder the new file is created in; `null` for the Library root. */
  parent: FileWorkspaceHandle | null;
  folderName: string;
}) {
  const { t } = useTranslation();
  const listingCache = useSWRConfig();
  const setTabs = useSetAtom(tabsAtom);
  const navigate = useNavigate();
  const [name, setName] = useState(folderName);
  const [color, setColor] = useState<"white" | "black">("white");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(files.map((file) => fileWorkspaceKey(file.handle))),
  );
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const { canCancel, abort, runAbortable } = useAbortableAction(true);
  const { pending, run, isMounted } = useSingleFlight();

  // The colour starts as the repertoire's colour of the files' chapters together (most of their
  // coloured chapters, White on a tie or none); a colour picked before the answer arrives stays.
  const colorPicked = useRef(false);
  useEffect(() => {
    let current = true;
    void repertoireFilesColor(files).then((shared) => {
      if (current && shared && !colorPicked.current) setColor(shared);
    });
    return () => {
      current = false;
    };
  }, [files]);
  const pickColor = (value: "white" | "black") => {
    colorPicked.current = true;
    setColor(value);
  };

  const chosen = files.filter((file) => ticked.has(fileWorkspaceKey(file.handle)));

  async function handleCombine() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("Common.RequireName"));
      return;
    }
    if (chosen.length === 0) return;
    await run(async () => {
      setError("");
      setSourceError("");
      await submitCreateRepertoireFromPgn({
        runAbortable,
        isMounted,
        t,
        request: (signal) =>
          combineRepertoireFiles({
            name: trimmed,
            color,
            files: chosen,
            parent,
            listingCache,
            setTabs,
            t,
            signal,
          }),
        onCreateRefusal: setError,
        onSourceRefusal: setSourceError,
        onComplete: (outcome) => {
          if (outcome.status === "opened") void navigate({ to: "/" });
          onClose();
        },
      });
    });
  }

  return (
    <AppModal
      opened
      onClose={() => {
        if (!pending) onClose();
      }}
      pending={pending}
      title={t("Repertoire.Combine.Title")}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void handleCombine();
        }}
      >
        <Stack>
          <Text size="sm">{t("Repertoire.Combine.Explanation")}</Text>
          <Stack gap={6} data-combine-files>
            {files.map((file) => {
              const key = fileWorkspaceKey(file.handle);
              return (
                <Checkbox
                  key={key}
                  label={file.name}
                  checked={ticked.has(key)}
                  disabled={pending}
                  onChange={(event) => {
                    const on = event.currentTarget.checked;
                    setTicked((previous) => {
                      const next = new Set(previous);
                      if (on) next.add(key);
                      else next.delete(key);
                      return next;
                    });
                    if (sourceError) setSourceError("");
                  }}
                />
              );
            })}
          </Stack>
          <TextInput
            label={t("Common.Name")}
            value={name}
            disabled={pending}
            onChange={(event) => {
              setName(event.currentTarget.value);
              if (error) setError("");
            }}
            error={error}
            data-autofocus
          />
          <RepertoireColorControl value={color} onChange={pickColor} disabled={pending} />
          <Text size="sm" c="dimmed">
            {t("Repertoire.Combine.Originals")}
          </Text>
          {sourceError && (
            <Text c="danger" size="sm" role="alert">
              {sourceError}
            </Text>
          )}
          <Button type="submit" loading={pending} disabled={chosen.length === 0}>
            {t("Repertoire.Combine.Submit")}
          </Button>
          {pending && canCancel && (
            <Button type="button" variant="default" onClick={abort}>
              {t("Common.Cancel")}
            </Button>
          )}
        </Stack>
      </form>
    </AppModal>
  );
}
