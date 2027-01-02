/** Asks the player whether an open form's changes are discarded; on "Discard" it goes on with `then`. */
type AskToLeave = (then: () => void) => void;

/** The open forms with unsaved changes, in the order they became changed. */
const changedForms = new Set<{ ask: AskToLeave }>();

/** Registers an open form as changed, for the quit and an update's restart; returns the unregister. */
export function registerChangedForm(ask: AskToLeave): () => void {
    const form = { ask };
    changedForms.add(form);
    return () => {
        changedForms.delete(form);
    };
}

export function hasChangedForm(): boolean {
    return changedForms.size > 0;
}

/**
 * Lets the form changed last ask its question and goes on with `then` after "Discard"; false when
 * no form is changed. The discarded form is removed before `then` runs: React has not cleaned up by
 * then, and a `then` that asks again would meet the same form.
 */
export function askChangedForm(then: () => void): boolean {
    const form = [...changedForms].at(-1);
    if (!form) return false;
    form.ask(() => {
        changedForms.delete(form);
        then();
    });
    return true;
}
