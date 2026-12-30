import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { PersonalStudioLink } from "@/bindings";
import { settingsBuildFacts } from "@/components/settings/settingsDescription";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { HelpTargetLink } from "./HelpTargetLink";
import { buildHelpTargets } from "./targets";
import { useTabTargetActions } from "./useTabTargetActions";

/**
 * A button in a Coach answer that opens a page, a setting or the feedback form, with the answer's
 * draft in it. It is named as the app names its target now; a target this build no longer has
 * stays the word it was.
 */
export function PersonalCoachStudioLink({
  link,
  onPageOpened,
}: {
  link: PersonalStudioLink;
  onPageOpened?: () => void;
}) {
  const { t } = useTranslation();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const actions = useTabTargetActions();
  const entry = useMemo(
    () => buildHelpTargets(t, settingsBuildFacts(coachEnabled)).get(link.target),
    [coachEnabled, link.target, t],
  );
  if (!entry) return <span>{link.label}</span>;
  return (
    <HelpTargetLink
      entry={entry}
      actions={actions}
      feedbackDraft={link.draft}
      onPageOpened={onPageOpened}
    />
  );
}
