import { AiModelFields, useAiModelSelection } from "@/components/panels/coach/AiModelSelection";
import { PERSONAL_COACH_DEFAULT_EFFORT } from "@/state/personalCoach";
import { useCoachErrorMessages } from "./useCoachErrorMessages";

/** The model the Coach answers with: the same choice as its model button. */
export function CoachModelSetting() {
  const state = useAiModelSelection({ defaultEffort: PERSONAL_COACH_DEFAULT_EFFORT });
  const errors = useCoachErrorMessages();
  return <AiModelFields state={state} errors={errors} />;
}
