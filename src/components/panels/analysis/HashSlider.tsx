import { tauri } from "@/platform/tauri";
import { Group, rem, Slider, Text } from "@mantine/core";
import { GripVertical } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { formatBytes } from "@/utils/format";

/** The slider runs over powers of two. Its right end is the memory limit, so the size is rounded to
 * whole MiB: an engine ignores a fractional Hash without a message. */
function hashSize(exponent: number): number {
  return Math.round(2 ** exponent);
}

export default function HashSlider(props: {
  value: number;
  setValue: (v: number) => void;
  ariaLabel?: string;
}) {
  const { i18n } = useTranslation();
  const [tempValue, setTempValue] = useState(Math.log2(props.value));

  useEffect(() => {
    setTempValue(Math.log2(props.value));
  }, [props.value]);

  const { data: memorySize } = useSWRImmutable("memory", async () => {
    return (await tauri.memorySize()) / 2;
  });

  const max = Math.log2(Math.floor(memorySize || 16));
  // The slider's arrow keys round to a whole step after its own limit, which can pass the limit.
  const withinLimit = (exponent: number) => Math.min(exponent, max);

  return (
    <Group wrap="nowrap" gap="sm">
      <Slider
        flex={1}
        min={0}
        max={max}
        value={tempValue}
        onChange={(v) => setTempValue(withinLimit(v))}
        onChangeEnd={(v) => props.setValue(hashSize(withinLimit(v)))}
        label={(v) => formatBytes(hashSize(v) * 1024 * 1024, i18n.language)}
        thumbLabel={props.ariaLabel}
        thumbChildren={<GripVertical style={{ width: rem(20), height: rem(20) }} strokeWidth={2} />}
        styles={(theme) => ({
          mark: {
            display: "flex",
          },
          thumb: {
            width: rem(20),
            height: rem(20),
            backgroundColor: theme.white,
            color: theme.colors.gray[5],
            border: `1px solid ${theme.colors.gray[2]}`,
          },
        })}
      />
      {/* The size stays readable without hovering the thumb. */}
      <Text size="sm" c="dimmed" miw="4.5rem" ta="right">
        {formatBytes(hashSize(tempValue) * 1024 * 1024, i18n.language)}
      </Text>
    </Group>
  );
}
