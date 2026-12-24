// A read must settle even when a mobile transport ignores AbortSignal.
// Never use this helper for mutation/payment submissions: an expired wait
// does not prove that a write did not execute.
export const READ_DEADLINE_MS = 8000;

export function readWithDeadline(read, timeoutMs = READ_DEADLINE_MS) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error('READ_TIMEOUT'));
            controller.abort();
        }, timeoutMs);
    });
    const operation = Promise.resolve().then(() => read(controller.signal));
    return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

export function unwrapRead(result) {
    if (result?.error) throw result.error;
    return result?.data;
}

// Publish each section as soon as it settles, independent of its siblings.
// Distinguish unavailable data from an actually empty list.
export async function loadReadSections(readers, publish, timeouts = {}) {
    await Promise.all(Object.entries(readers).map(async ([name, read]) => {
        let result;
        try {
            result = { status: 'ready', data: await readWithDeadline(read, timeouts[name]) };
        } catch {
            result = { status: 'error' };
        }
        publish(name, result);
    }));
}
