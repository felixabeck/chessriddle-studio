import { AiModelFields, useAiModelSelection } from "@/components/panels/coach/AiModelSelection";
import { PERSONAL_COACH_DEFAULT_EFFORT } from "@/state/personalCoach";
import { useCoachErrorMessages } from "./useCoachErrorMessages";

/** The model the Coach and the Assistant answer with: the same choice as their model button. */
export function CoachModelSetting() {
  const state = useAiModelSelection();
  const errors = useCoachErrorMessages();
  return (
    <AiModelFields
      state={state}
      errors={errors}
      coachDefaultEffort={PERSONAL_COACH_DEFAULT_EFFORT}
    />
  );
}
