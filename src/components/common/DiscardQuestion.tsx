import { Button, Group, Stack, Text } from "@mantine/core";
import { AppModal } from "./AppModal";

/** The question before something the player made or typed is discarded. Escape means "keep". */
export function DiscardQuestion({
  opened,
  title,
  body,
  keepLabel,
  confirmLabel,
  testId,
  onKeep,
  onDiscard,
}: {
  opened: boolean;
  title: string;
  /** What is lost, where the title does not say it. */
  body?: string;
  keepLabel: string;
  confirmLabel: string;
  /** The modal's test id; its buttons are `<testId>-keep` and `<testId>-confirm`. */
  testId: string;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <AppModal
      opened={opened}
      onClose={onKeep}
      title={title}
      size="sm"
      centered
      data-testid={testId}
    >
      <Stack gap="md">
        {body && <Text size="sm">{body}</Text>}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onKeep} data-testid={`${testId}-keep`}>
            {keepLabel}
          </Button>
          <Button color="danger" onClick={onDiscard} data-testid={`${testId}-confirm`}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
