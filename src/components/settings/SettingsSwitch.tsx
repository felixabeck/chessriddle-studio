import { type PrimitiveAtom, useAtom } from "jotai";
import { useContext } from "react";
import { RowSwitch } from "@/components/common/SwitchRow";
import { SettingLabelContext } from "./SettingsLayout";

export default function SettingsSwitch({
  atom,
  label,
}: {
  atom: PrimitiveAtom<boolean>;
  label?: string;
}) {
  const inheritedLabel = useContext(SettingLabelContext);
  const [checked, setChecked] = useAtom(atom);
  return <RowSwitch label={label || inheritedLabel} checked={checked} onChange={setChecked} />;
}
