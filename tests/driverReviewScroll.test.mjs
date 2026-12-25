import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureDriverReviewAnchor, restoreDriverReviewAnchor } from '../src/utils/driverReviewScroll.js';

function fixture() {
    const layout = { a: 110, b: 250, c: 620, d: 840 };
    const pane = {
        scrollTop: 100,
        ownerDocument: { defaultView: { innerHeight: 650 } },
        getBoundingClientRect: () => ({ top: 70, bottom: 700 }),
        querySelectorAll: () => Object.keys(layout).map(id => ({
            getAttribute: () => id,
            getBoundingClientRect: () => ({ top: layout[id] - pane.scrollTop, bottom: layout[id] - pane.scrollTop + 115 }),
        })),
    };
    return { pane, layout };
}

test('approval keeps the selected visible card in the same viewport position', () => {
    const { pane, layout } = fixture();
    const anchor = captureDriverReviewAnchor(pane, 'b');
    assert.equal(anchor.id, 'b');
    layout.b += 48; // an action row grows above the documents
    restoreDriverReviewAnchor(pane, anchor);
    assert.equal(pane.scrollTop, 148);
    assert.equal(layout.b - pane.scrollTop, anchor.top);
});
test('rejection compensates for content shrinking above the document', () => {
    const { pane, layout } = fixture();
    const anchor = captureDriverReviewAnchor(pane, 'b');
    layout.b -= 40;
    restoreDriverReviewAnchor(pane, anchor);
    assert.equal(pane.scrollTop, 60);
});
test('when the operator has moved, capture the visible document instead', () => {
    const { pane, layout } = fixture();
    pane.scrollTop = 450;
    const anchor = captureDriverReviewAnchor(pane, 'a');
    assert.equal(anchor.id, 'c');
    layout.c += 20;
    restoreDriverReviewAnchor(pane, anchor);
    assert.equal(pane.scrollTop, 470);
});
test('unchanged layout, missing card, or different pane never force scrolling', () => {
    const { pane, layout } = fixture();
    const anchor = captureDriverReviewAnchor(pane, 'b');
    restoreDriverReviewAnchor(pane, anchor);
    assert.equal(pane.scrollTop, 100);
    delete layout.b;
    restoreDriverReviewAnchor(pane, anchor);
    assert.equal(pane.scrollTop, 100);
    const other = fixture().pane;
    restoreDriverReviewAnchor(other, anchor);
    assert.equal(other.scrollTop, 100);
    pane.scrollTop = 1500;
    assert.equal(captureDriverReviewAnchor(pane, 'b'), null);
});
test('document review refreshes in place, guards against stale responses, and preserves draft notes', () => {
    const page = readFileSync(new URL('../src/pages/AdminDriverApplicationsPage.jsx', import.meta.url), 'utf8');
    assert.match(page, /loadDetail\(detail\.application_code, \{ preserveDocumentId: document\.id \}\)/);
    assert.match(page, /if \(!inPlace\) setDetailLoading\(true\)/);
    assert.match(page, /if \(!inPlace\) setReason\(result\?\.status_reason/);
    assert.match(page, /activeCodeRef\.current === applicationCode && detailRequestRef\.current === requestId/);
    assert.match(page, /useLayoutEffect\(\(\) => \{[\s\S]*?restoreDriverReviewAnchor\(detailPaneRef\.current, anchor\)/);
    assert.match(page, /data-review-document-id=\{document\.id\}/);
});
