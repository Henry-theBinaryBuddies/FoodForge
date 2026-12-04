//The agent in mock mode (no Groq): real tool handlers and nutrition math against the fake services.
const { state, resetFakes } = require("./helpers");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { runAgent } = require("../agent");
const { toolHandlers } = require("../tools");
const { searchRecipes } = toolHandlers;
const { buildTargets } = require("../targets");

beforeEach(resetFakes);

const GOAL = "Create a recipe using these ingredients: Chicken, Rice, Broccoli.";
const rules = (ingredients, foodPref = {}) => ({
    selections: { ingredients, macros: {}, foodPref },
    ingredientNames: [...ingredients, "Olive Oil", "Salt"],
});

test("agent (mock): researches with both tools, then returns a checked recipe with real nutrition", async () => {
    const result = await runAgent(GOAL, [], rules(["Chicken", "Rice", "Broccoli"]));

    assert.deepEqual(result.toolsUsed.map((t) => t.tool), ["searchRecipes", "getIngredientNutrition"]);
    assert.equal(result.nutritionComplete, true);
    assert.equal(result.targetsMet, true);
    assert.ok(result.recipe.calories > 0);
    assert.match(result.timing.steps[0].label, /^mock research 1/);   //labelled mock, not groq
    //every ingredient came from the user's list or the pantry staples
    const allowed = ["Chicken", "Rice", "Broccoli", "Olive Oil", "Salt"];
    assert.ok(result.recipe.ingredients.every((i) => allowed.includes(i.name)));
    assert.ok(state.calls.includes("POST /recipe/validate"));
});

test("agent (mock): picks the user's cuisine and flavor", async () => {
    const result = await runAgent(GOAL, [], rules(["Chicken", "Rice"], { Cuisine: ["Thai"], "Flavor Profile": ["Spicy"] }));
    assert.equal(result.recipe.cuisine, "Thai");
    assert.deepEqual(result.recipe.flavors, ["Spicy"]);
});

test("agent (mock): a missed nutrition target is reported, not hidden", async () => {
    //Protein High = 35-49 g per serving; the mock recipe's fake protein is far lower
    const targets = buildTargets({ Protein: "High" }, { Protein: { High: "35-49g" } });
    const result = await runAgent(GOAL, targets, rules(["Rice", "Broccoli"]));
    assert.equal(result.targetsMet, false);
    assert.match(result.targetMisses[0], /Protein is .* target is High/);
});

test("agent (mock): with the nutrition service down the recipe is returned but flagged incomplete", async () => {
    state.nutritionDown = true;
    const result = await runAgent(GOAL, [], rules(["Chicken", "Rice"]));
    assert.equal(result.nutritionComplete, false);
    assert.equal(result.recipe.calories, 0);
});

test("tools: a search that fails gives the model an error to work with, not a crash", async () => {
    state.recipeDown = true;
    const result = await searchRecipes({ ingredients: ["Chicken"] });
    assert.match(result.error, /unavailable/);
});

test("tools: a search aborted by the run's signal throws instead of hiding the cancel", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(searchRecipes({ ingredients: ["Chicken"] }, { signal: controller.signal }));
});

test("agent: a request cancelled before it starts stops with status 499", async () => {
    const cancel = new AbortController();
    cancel.abort();
    await assert.rejects(
        runAgent(GOAL, [], rules(["Chicken", "Rice"]), cancel.signal),
        (err) => err.status === 499,
    );
});

test("agent: if the recipe service is down the run fails rather than returning an unchecked recipe", async () => {
    state.recipeDown = true;
    await assert.rejects(runAgent(GOAL, [], rules(["Chicken", "Rice"])));
});
