import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { backgroundReviewStrengthAtom } from "@/state/atoms";
import type { BackgroundReviewStrength } from "@/state/backgroundReviewSettings";
import { reviewStrengthOptions } from "./reviewStrengthOptions";
import SettingsSelect from "./SettingsSelect";

/** Wide enough for the longest option in every catalogue; the row caps it on narrow windows. */
const CONTROL_WIDTH = "18rem";

/** Settings row control for how long an automatic review searches each position. */
export default function ReviewStrengthSetting() {
  const { t } = useTranslation();
  const [strength, setStrength] = useAtom(backgroundReviewStrengthAtom);
  return (
    <SettingsSelect
      w={CONTROL_WIDTH}
      maw="100%"
      allowDeselect={false}
      data={reviewStrengthOptions(t)}
      value={strength}
      onChange={(value) => value && setStrength(value as BackgroundReviewStrength)}
    />
  );
}
