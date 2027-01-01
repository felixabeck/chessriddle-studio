import { ColorInput } from "@mantine/core";
import { useContext, useEffect, useState } from "react";
import { parseHexColor, parseLenientHexColor } from "@/state/hexColor";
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

  const commitDraft = (restoreInvalid: boolean) => {
    const parsed = parseLenientHexColor(draft);
    if (parsed !== null) {
      if (parsed !== color) onChange(parsed);
      setDraft(parsed);
    } else if (restoreInvalid) {
      setDraft(color);
    }
  };

  return (
    <ColorInput
      aria-label={label}
      format="hex"
      fixOnBlur={false}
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
      onBlur={() => commitDraft(true)}
      onKeyDown={(event) => {
        if (event.key === "Enter") commitDraft(false);
      }}
    />
  );
}
