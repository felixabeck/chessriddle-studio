import { Button, Group, Input, Stack, Text } from "@mantine/core";
import { File, Folder, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import useSWR from "swr";
import type { EngineResourceHandle } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { tauri } from "@/platform/tauri";
import { capabilityKey } from "@/utils/pathCapabilities";

/** The files or folders attached to one engine option, each removable, and the way to attach. */
export function AttachedEngineResources({
  label,
  description,
  kind,
  resources,
  onPick,
  onRemove,
}: {
  label: string;
  description?: ReactNode;
  kind: EngineResourceHandle["kind"];
  resources: readonly EngineResourceHandle[];
  /** Absent for an option whose stored entries can only be removed. */
  onPick?: () => void;
  onRemove: (resource: EngineResourceHandle) => void;
}) {
  const { t } = useTranslation();
  const action =
    kind === "file" && resources.length > 0 ? t("Engines.Attachment.Replace") : t("Common.Add");
  return (
    <Input.Wrapper
      labelElement="div"
      label={label}
      description={description}
      inputWrapperOrder={["label", "input", "description", "error"]}
    >
      <Stack gap="xs" align="flex-start">
        {resources.map((resource) => (
          <AttachedResource
            key={capabilityKey(resource)}
            resource={resource}
            onRemove={() => onRemove(resource)}
          />
        ))}
        {onPick && (
          <Button
            variant="default"
            aria-label={`${action}: ${label}`}
            leftSection={kind === "directory" ? <Folder size="1rem" /> : <File size="1rem" />}
            onClick={onPick}
          >
            {action}
          </Button>
        )}
      </Stack>
    </Input.Wrapper>
  );
}

function AttachedResource({
  resource,
  onRemove,
}: {
  resource: EngineResourceHandle;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  // Asked again on focus, because a drive may have been connected or removed meanwhile. A failed
  // question says nothing about the entry, so it is left unmarked and asked again on focus only.
  const { data: available } = useSWR(
    ["engine-resource-available", capabilityKey(resource)],
    () => tauri.engineResourceAvailable(resource),
    { shouldRetryOnError: false },
  );
  const status = available === false ? t("Engines.Attachment.Unavailable") : undefined;
  return (
    <Group gap="xs" wrap="nowrap" maw="100%">
      <Text size="sm" miw={0} style={{ overflowWrap: "anywhere" }}>
        {resource.displayName}
      </Text>
      {status && (
        <Text size="sm" c="danger">
          {status}
        </Text>
      )}
      <IconAction
        label={`${t("Common.Remove")}: ${resource.displayName}${status ? ` (${status})` : ""}`}
        onClick={onRemove}
      >
        <X size="1rem" />
      </IconAction>
    </Group>
  );
}
