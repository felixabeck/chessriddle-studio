import { CoachJobHost } from "./CoachJobHost";
import RepertoireCheckHost from "./RepertoireCheckHost";

/** What the Coach has running in the background, in one chunk that stays out of the start. */
export default function CoachRunnersHost() {
  return (
    <>
      <RepertoireCheckHost />
      <CoachJobHost />
    </>
  );
}
