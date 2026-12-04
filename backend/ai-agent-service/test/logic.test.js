//Unit tests for the pure pieces: nutrition targets, timing and deadlines, and the nutrition math.
require("./helpers");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { buildTargets, checkTargets } = require("../targets");
const { createTimer, createDeadline } = require("../timing");
const { computeNutrition } = require("../nutrition");
const { state, resetFakes } = require("./helpers");

beforeEach(resetFakes);

const RANGES = {
    Calories: { Low: "<400", Medium: "400-599", High: "800+" },
    Fat: { Low: "<25% of cal" },
};

test("targets: ranges like <400, 400-599 and 800+ are parsed", () => {
    const [low, medium, high] = ["Low", "Medium", "High"].map((c) => buildTargets({ Calories: c }, RANGES)[0]);
    assert.deepEqual([low.min, low.max], [undefined, 400]);
    assert.deepEqual([medium.min, medium.max], [400, 599]);
    assert.deepEqual([high.min, high.max], [800, undefined]);
});

test("targets: a macro with no choice is skipped", () => {
    assert.deepEqual(buildTargets({ Calories: null }, RANGES), []);
});

test("targets: values outside the range are reported, values inside are not", () => {
    const targets = buildTargets({ Calories: "Medium" }, RANGES);
    assert.deepEqual(checkTargets({ calories: 500 }, targets), []);
    const misses = checkTargets({ calories: 700 }, targets);
    assert.equal(misses.length, 1);
    assert.match(misses[0], /Calories is 700 kcal per serving, target is Medium/);
});

test("targets: '% of calories' targets are worked out from the macro's calories", () => {
    const targets = buildTargets({ Fat: "Low" }, RANGES);
    //10 g fat = 90 kcal of 300 = 30%, over the 25% limit
    assert.equal(checkTargets({ calories: 300, fat: 10 }, targets).length, 1);
    //5 g fat = 45 kcal of 300 = 15%
    assert.deepEqual(checkTargets({ calories: 300, fat: 5 }, targets), []);
});

test("timer: a step is recorded even when it throws", async () => {
    const timer = createTimer();
    await timer.timed("ok step", async () => 1);
    await assert.rejects(timer.timed("bad step", async () => { throw new Error("boom"); }), /boom/);
    assert.deepEqual(timer.summary().steps.map((s) => s.label), ["ok step", "bad step"]);
    assert.match(timer.line(), /^\[agent\] ok step .*bad step .*\| total/);
});

test("deadline: fires when time runs out, or as soon as the cancel signal fires", async () => {
    const timesOut = createDeadline(20);
    assert.equal(timesOut.signal.aborted, false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(timesOut.signal.aborted, true);

    const cancel = new AbortController();
    const cancellable = createDeadline(60000, cancel.signal);
    assert.equal(cancellable.signal.aborted, false);
    assert.ok(cancellable.remaining() > 50000);
    cancel.abort();
    assert.equal(cancellable.signal.aborted, true);
});

test("nutrition: per-serving totals come from USDA values per 100 g", async () => {
    //300 g chicken (120 kcal/100 g) + 100 g rice (360 kcal/100 g) = 720 kcal, 2 servings
    const result = await computeNutrition([
        { name: "Chicken", quantity: 300, unit: "g", lookup: "chicken breast" },
        { name: "Rice", quantity: 100, unit: "g", lookup: "white rice" },
    ], 2);
    assert.equal(result.calories, 360);
    assert.equal(result.protein, 36.5);   //(66 + 7) / 2
    assert.deepEqual(result.sources.map((s) => s.matchedFood), ["Chicken breast, raw", "Rice, white, raw"]);
});

test("nutrition: an ingredient with no USDA data is left out and marked, not counted as zero", async () => {
    const result = await computeNutrition([
        { name: "Rice", quantity: 100, unit: "g", lookup: "white rice" },
        { name: "Tofu", quantity: 100, unit: "g", lookup: "unknown food" },
    ], 1);
    assert.equal(result.calories, 360);
    assert.equal(result.sources[1].matchedFood, null);
    assert.ok(result.sources[1].note);
});

test("nutrition: a nutrition service that is down gives missing data, not a crash", async () => {
    state.nutritionDown = true;
    const result = await computeNutrition([{ name: "Rice", quantity: 100, unit: "g", lookup: "white rice" }], 1);
    assert.equal(result.calories, 0);
    assert.equal(result.sources[0].matchedFood, null);
});
