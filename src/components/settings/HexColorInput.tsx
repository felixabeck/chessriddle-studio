import { ColorInput } from "@mantine/core";
import { useContext, useEffect, useState } from "react";
import { parseHexColor } from "@/state/hexColor";
import { SettingLabelContext } from "./SettingsLayout";

/** A setting's `#rrggbb` colour: presets, a picker and a text field. */
export default function HexColorInput({
  color,
  onChange,
  presets,
}: {
  color: string;
  onChange: (color: string) => void;
  presets: readonly string[];
}) {
  const label = useContext(SettingLabelContext);
  // Typed text stays local until it is a complete colour, so a half-typed value never paints the board.
  const [draft, setDraft] = useState(color);

  useEffect(() => {
    setDraft(color);
  }, [color]);

  return (
    <ColorInput
      aria-label={label}
      format="hex"
      value={draft}
      swatches={[...presets]}
      swatchesPerRow={presets.length}
      withEyeDropper={false}
      w="10rem"
      onChange={(next) => {
        setDraft(next);
        const parsed = parseHexColor(next);
        if (parsed !== null && parsed !== color) onChange(parsed);
      }}
      onBlur={() => setDraft(color)}
    />
  );
}
