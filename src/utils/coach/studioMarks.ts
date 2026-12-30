/** What the inside of a Studio mark starts with (`STUDIO_MARK_PREFIX` in `studio_help.rs`). */
export const STUDIO_MARK_PREFIX = "studio:";

/** The mark a Coach answer links a page, a setting or the feedback form with. */
export const studioMark = (target: string) => `[[${STUDIO_MARK_PREFIX}${target}]]`;
