import { Button, Group, Text } from "@mantine/core";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/**
 * The head of a list view: back to the Repertoire table (absent in a tree tab's Folders view,
 * where the view switch goes back), the list's title and its figures.
 */
export function ListHeader({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs">
      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
        {onBack && (
          <Button
            size="xs"
            variant="subtle"
            leftSection={<ArrowLeft size="0.875rem" />}
            onClick={onBack}
            data-repertoire-list-back
          >
            {t("Board.Repertoire.Back")}
          </Button>
        )}
        <Text fz="sm" fw={600} truncate="end">
          {title}
        </Text>
      </Group>
      {children}
    </Group>
  );
}
