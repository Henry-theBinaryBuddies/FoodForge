//records how long each step of an agent run takes
function createTimer() {
    const startedAt = performance.now();
    const steps = [];

    //runs fn and records how long it took under `label`, even if it throws
    async function timed(label, fn) {
        const t0 = performance.now();
        try {
            return await fn();
        } finally {
            steps.push({ label, ms: Math.round(performance.now() - t0) });
        }
    }

    function summary() {
        return { totalMs: Math.round(performance.now() - startedAt), steps };
    }

    //one readable log line, e.g. "[agent] groq research 1 1.4s · searchRecipes 0.1s | total 7.6s"
    function line() {
        const { totalMs, steps } = summary();
        const parts = steps.map((s) => `${s.label} ${(s.ms / 1000).toFixed(1)}s`);
        return `[agent] ${parts.join(" · ")} | total ${(totalMs / 1000).toFixed(1)}s`;
    }

    return { timed, summary, line };
}

//a time budget: `signal` fires when time is up (or when cancelSignal fires, e.g. the user left),
//`remaining()` says how much time is left
function createDeadline(ms, cancelSignal) {
    const endsAt = performance.now() + ms;
    const limits = [AbortSignal.timeout(ms)];
    if (cancelSignal) limits.push(cancelSignal);
    return {
        signal: AbortSignal.any(limits),
        remaining: () => endsAt - performance.now(),
    };
}

module.exports = { createTimer, createDeadline };
