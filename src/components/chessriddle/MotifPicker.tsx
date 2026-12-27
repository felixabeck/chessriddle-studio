import {
  Button,
  Input,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import AppPopover from "@/components/common/AppPopover";
import { motifCategoryLabels, motifDescription, motifLabel } from "./trainingLabels";
import { ALL_MOTIFS_ICON, CATEGORY_ORDER, motifMeta } from "./motifCatalog";
import classes from "./MotifPicker.module.css";

/** One motif, or all of them, from a panel with the website's categories. */
export default function MotifPicker({
  motifs,
  value,
  disabled,
  onChange,
}: {
  motifs: string[];
  value: string | null;
  disabled: boolean;
  onChange: (motif: string | null) => void;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const labelId = useId();
  const valueId = useId();
  const [category, setCategory] = useState("all");
  const labels = motifCategoryLabels(t);
  const available = CATEGORY_ORDER.filter((item) =>
    motifs.some((name) => motifMeta(name).category === item),
  );
  const activeCategory = available.some((item) => item === category) ? category : "all";
  const allLabel = t("Training.Settings.AllMotifs");
  const choose = (motif: string | null) => {
    onChange(motif);
    setOpened(false);
  };
  const option = (name: string | null) => {
    const hint = name ? motifDescription(name, t) : null;
    return (
      <UnstyledButton
        key={name ?? "all"}
        className={classes.motif}
        aria-pressed={value === name}
        data-chosen={value === name || undefined}
        aria-description={hint ?? undefined}
        data-tooltip={hint ?? undefined}
        onClick={() => choose(name)}
      >
        <span className={classes.motifIcon} aria-hidden>
          {name ? motifMeta(name).icon : ALL_MOTIFS_ICON}
        </span>
        <Text component="span" size="xs" className={classes.motifLabel}>
          {name ? motifLabel(name, t) : allLabel}
        </Text>
      </UnstyledButton>
    );
  };
  return (
    <Input.Wrapper label={t("Training.Settings.Motif")} labelProps={{ id: labelId }}>
      <AppPopover
        opened={opened && !disabled}
        onChange={setOpened}
        width="min(640px, calc(100vw - 32px))"
        position="bottom-start"
        returnFocus
      >
        <AppPopover.Target>
          <Button
            fullWidth
            variant="default"
            disabled={disabled}
            aria-labelledby={`${labelId} ${valueId}`}
            aria-haspopup="dialog"
            aria-expanded={opened && !disabled}
            onClick={() => setOpened((current) => !current)}
            leftSection={<span aria-hidden>{value ? motifMeta(value).icon : ALL_MOTIFS_ICON}</span>}
            rightSection={<ChevronDown size={16} aria-hidden />}
            styles={{
              label: { flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis" },
            }}
          >
            <span id={valueId}>{value ? motifLabel(value, t) : allLabel}</span>
          </Button>
        </AppPopover.Target>
        <AppPopover.Dropdown role="dialog" aria-labelledby={labelId}>
          <Stack gap="sm">
            <SegmentedControl
              size="xs"
              className={classes.categories}
              classNames={{ control: classes.category }}
              value={activeCategory}
              onChange={setCategory}
              aria-labelledby={labelId}
              data={(["all", ...available] as const).map((item) => ({
                value: item,
                label: labels[item],
              }))}
            />
            <ScrollArea.Autosize mah={280} type="auto" offsetScrollbars>
              <SimpleGrid cols={{ base: 3, xs: 5 }} spacing={4}>
                {activeCategory === "all" && option(null)}
                {motifs
                  .filter(
                    (name) =>
                      activeCategory === "all" || motifMeta(name).category === activeCategory,
                  )
                  .map(option)}
              </SimpleGrid>
            </ScrollArea.Autosize>
          </Stack>
        </AppPopover.Dropdown>
      </AppPopover>
    </Input.Wrapper>
  );
}
