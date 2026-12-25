// Keep the currently visible document at its viewport position when the
// server updates review badges, notes or actions above the documents.
const cards = pane => Array.from(pane.querySelectorAll('[data-review-document-id]'));
const cardId = card => card.getAttribute('data-review-document-id');

export function captureDriverReviewAnchor(pane, documentId) {
    if (!pane) return null;
    const bounds = pane.getBoundingClientRect();
    const viewportHeight = pane.ownerDocument?.defaultView?.innerHeight ?? Infinity;
    const visibleTop = Math.max(0, bounds.top);
    const visibleBottom = Math.min(viewportHeight, bounds.bottom);
    if (visibleBottom <= visibleTop) return null;
    const visible = cards(pane).filter(card => {
        const rect = card.getBoundingClientRect();
        return rect.bottom > visibleTop && rect.top < visibleBottom;
    });
    // If the operator already moved, preserve the document now in view,
    // not the one they originally clicked.
    const card = visible.find(item => cardId(item) === String(documentId)) || visible[0];
    return card ? { pane, id: cardId(card), top: card.getBoundingClientRect().top } : null;
}

export function restoreDriverReviewAnchor(pane, anchor) {
    if (!pane || !anchor || anchor.pane !== pane) return;
    const card = cards(pane).find(item => cardId(item) === anchor.id);
    if (!card) return;
    const delta = card.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) pane.scrollTop += delta;
}
