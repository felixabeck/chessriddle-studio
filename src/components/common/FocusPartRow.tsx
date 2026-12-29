import { Button, Group, Text, type TextProps } from "@mantine/core";
import { Crosshair } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import styles from "./FocusPartRow.module.css";

type FocusPartRowProps = {
  /** What is shown or trained: the sentence that names the focused part. */
  children: ReactNode;
  /** The moves leading to the part, shown on hover. */
  line: string;
  onShowWhole: () => void;
  withIcon?: boolean;
  textProps?: Pick<TextProps, "size" | "fw">;
};

/**
 * The focused part of a repertoire and the way back to the whole of it. In a narrow panel the
 * button moves below the text; its label is never cut.
 */
export function FocusPartRow({
  children,
  line,
  onShowWhole,
  withIcon = false,
  textProps,
}: FocusPartRowProps) {
  const { t } = useTranslation();
  return (
    <Group justify="space-between" align="center" gap="xs">
      <Group gap={6} wrap="nowrap" className={styles.part}>
        {withIcon && <Crosshair size="0.875rem" aria-hidden className={styles.icon} />}
        <Text {...textProps} className="wrap-anywhere" data-tooltip={line}>
          {children}
        </Text>
      </Group>
      <Button
        size="compact-xs"
        variant="subtle"
        className={`wrap-button ${styles.showWhole}`}
        data-tooltip={t("Notation.Focus.ShowWholeHint")}
        onClick={onShowWhole}
      >
        {t("Notation.Focus.ShowWhole")}
      </Button>
    </Group>
  );
}
