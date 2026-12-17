import {
  Button,
  Group,
  Input,
  Radio,
  ScrollArea,
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import AppPopover from "@/components/common/AppPopover";
import { motifCategoryLabels, motifLabel } from "./trainingLabels";
import { ALL_MOTIFS_ICON, CATEGORY_ORDER, CATEGORY_PATHS, motifMeta } from "./motifCatalog";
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
    const label = name ? motifLabel(name, t) : allLabel;
    return (
      <Tooltip key={name ?? "all"} label={label}>
        <Button
          variant={value === name ? "light" : "subtle"}
          aria-pressed={value === name}
          onClick={() => choose(name)}
          h="auto"
          p="xs"
          styles={{ label: { whiteSpace: "normal", width: "100%" } }}
        >
          <Stack gap={4} align="center" w="100%">
            <Text component="span" size="lg" aria-hidden>
              {name ? motifMeta(name).icon : ALL_MOTIFS_ICON}
            </Text>
            <Text component="span" size="xs" className={classes.motifLabel}>
              {label}
            </Text>
          </Stack>
        </Button>
      </Tooltip>
    );
  };
  return (
    <Input.Wrapper label={t("Training.Settings.Motif")} labelProps={{ id: labelId }}>
      <AppPopover
        opened={opened && !disabled}
        onChange={setOpened}
        width="min(560px, calc(100vw - 32px))"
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
            <Radio.Group
              value={activeCategory}
              onChange={setCategory}
              label={t("Training.Settings.Motif")}
              styles={{ label: { display: "none" } }}
            >
              <Group gap={6}>
                {(["all", ...available] as const).map((item) => (
                  <Radio.Card
                    key={item}
                    value={item}
                    radius="sm"
                    className={classes.category}
                    tabIndex={activeCategory === item ? 0 : -1}
                  >
                    <Group gap={4} wrap="nowrap">
                      {item !== "all" && (
                        <svg
                          width={16}
                          height={16}
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          aria-hidden
                        >
                          <path d={CATEGORY_PATHS[item]} />
                        </svg>
                      )}
                      <span>{labels[item]}</span>
                    </Group>
                  </Radio.Card>
                ))}
              </Group>
            </Radio.Group>
            <ScrollArea.Autosize mah={280} type="auto" offsetScrollbars>
              <SimpleGrid cols={{ base: 3, xs: 5 }} spacing="xs">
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
