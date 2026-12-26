/**
 * Mantine hides a Pill's remove button from the keyboard and assistive technology; a pill whose
 * only way out is that button spreads these into `removeButtonProps`, with an `aria-label`.
 */
export const REACHABLE_PILL_REMOVE = { tabIndex: 0, "aria-hidden": false } as const;
