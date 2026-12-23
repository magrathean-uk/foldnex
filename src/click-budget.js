/**
 * Foldnex - Click budget
 * The one deadline of a click, and waiting for a promise no longer than that.
 */

/**
 * One deadline for a click. remaining() counts down to it; abortAt(ms) returns
 * a signal that aborts ms before it. dispose() clears pending timers.
 */
export function createClickBudget(totalMs, now = () => performance.now()) {
  const deadline = now() + Math.max(0, Number(totalMs) || 0);
  const timers = new Set();
  return {
    deadline,
    remaining() {
      return Math.max(0, deadline - now());
    },
    abortAt(msBeforeDeadline = 0) {
      const controller = new AbortController();
      const reason = () => new Error('The click budget ran out');
      const wait = deadline - Math.max(0, Number(msBeforeDeadline) || 0) - now();
      if (wait <= 0) {
        controller.abort(reason());
        return controller.signal;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        controller.abort(reason());
      }, wait);
      timers.add(timer);
      return controller.signal;
    },
    dispose() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    }
  };
}

/**
 * Settle with the promise's outcome, or with 'timeout' after ms (or at
 * `cutoffAt`), never rejecting. With `strict`, an outcome that settles after the cutoff is a
 * timeout too, even when a busy event loop has not run the timer yet.
 */
export function settleWithin(promise, ms, { strict = false, cutoffAt = null } = {}) {
  // `cutoffAt` is a fixed performance.now() timestamp: the cutoff then cannot
  // move when the caller is slow to get here.
  const cutoff = Number.isFinite(cutoffAt) ? cutoffAt : performance.now() + Math.max(0, Number(ms) || 0);
  const wait = Math.max(0, cutoff - performance.now());
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ state: 'timeout' }), wait);
    const settle = outcome => {
      clearTimeout(timer);
      resolve(strict && performance.now() > cutoff ? { state: 'timeout' } : outcome);
    };
    Promise.resolve(promise).then(value => settle({ state: 'fulfilled', value }), reason => settle({ state: 'rejected', reason }));
  });
}
