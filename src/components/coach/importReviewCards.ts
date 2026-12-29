function show(element: HTMLElement | null) {
    element?.scrollIntoView({ block: "center" });
    element?.focus({ preventScroll: true });
}

/** Brings the review card with this id into view and focuses it. */
export function showReviewCard(cardId: string) {
    show(document.getElementById(cardId));
}

/**
 * Brings the first field the card's open editor refuses into view, or the card without one. The
 * editor carries `data-review-editor`: a card can hold other fields, which hold no save.
 */
export function showRefusedField(cardId: string) {
    const card = document.getElementById(cardId);
    show(card?.querySelector<HTMLElement>('[data-review-editor] [aria-invalid="true"]') ?? card);
}
