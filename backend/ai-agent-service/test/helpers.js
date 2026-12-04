//Test setup shared by every test file. Require this FIRST: it sets the environment before the
//service code reads it, and replaces fetch so the tests need no running services, key or database.

process.env.AI_MODE = "mock";
process.env.SERVICE_API_KEY = "test-key";
process.env.RECIPE_SERVICE_URL = "http://recipe.test";
process.env.NUTRITION_SERVICE_URL = "http://nutrition.test";
process.env.GROQ_API_KEY = "not-used-in-mock-mode";

const STAPLES = ["Olive Oil", "Salt", "Water"];
const SELECTABLE = ["Chicken", "Beef", "Tofu", "Rice", "Broccoli", "Spinach", "Pasta"];
const DIET_EXCLUSIONS = {
    Vegetarian: ["Chicken", "Beef"],
    Vegan: ["Chicken", "Beef"],
    "Gluten-Free": ["Pasta"],
};

//what GET /options and GET /rules of the recipe service return (same shape, tiny data)
const OPTIONS = {
    ingredients: [{ name: "All", items: SELECTABLE.map((name) => ({ name })) }],
    foodPref: [
        { name: "Cuisine", toggles: [{ name: "Italian" }, { name: "Thai" }] },
        { name: "Diet", toggles: Object.keys(DIET_EXCLUSIONS).map((name) => ({ name })) },
        { name: "Flavor Profile", toggles: [{ name: "Mild" }, { name: "Spicy" }] },
    ],
    macros: [
        { name: "Calories", toggles: [{ name: "Low", description: "<400" }, { name: "High", description: "800+" }] },
        { name: "Protein", toggles: [{ name: "High", description: "35-49g" }] },
    ],
};
const RULES = { staples: STAPLES, dietExclusions: DIET_EXCLUSIONS, minSelectedUsed: 2 };

//USDA values per 100 g, by lookup name; anything else gets the default
const NUTRITION = {
    "chicken breast": { matchedFood: "Chicken breast, raw", calories: 120, protein: 22, fat: 3, carbs: 0 },
    "white rice": { matchedFood: "Rice, white, raw", calories: 360, protein: 7, fat: 1, carbs: 80 },
};
const DEFAULT_FOOD = { matchedFood: "Some food", calories: 100, protein: 5, fat: 2, carbs: 15 };

const state = { recipeDown: false, nutritionDown: false, calls: [] };

//fake fetch for recipe.test and nutrition.test; everything else (the tests' own server) uses the real one
const realFetch = globalThis.fetch;
globalThis.fetch = async function fakeFetch(input, options = {}) {
    const url = new URL(input);
    if (url.hostname !== "recipe.test" && url.hostname !== "nutrition.test") return realFetch(input, options);

    options.signal?.throwIfAborted();
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const body = options.body ? JSON.parse(options.body) : null;
    state.calls.push(`${options.method ?? "GET"} ${url.pathname}`);

    if (url.hostname === "nutrition.test") {
        if (state.nutritionDown) throw new TypeError("fetch failed");
        const food = NUTRITION[url.searchParams.get("ingredient")] ?? DEFAULT_FOOD;
        if (url.searchParams.get("ingredient") === "unknown food") return reply(404, { error: "No USDA match." });
        return reply(200, food);
    }

    if (state.recipeDown) throw new TypeError("fetch failed");
    switch (url.pathname) {
        case "/options": return reply(200, OPTIONS);
        case "/rules": return reply(200, RULES);
        case "/recipe/search": return reply(200, []);
        case "/recipe/validate": {
            //same idea as the real rules: every ingredient must be one the user picked or a staple
            const allowedNames = [...body.selections.ingredients, ...STAPLES];
            const bad = body.recipe.ingredients.filter((i) => !allowedNames.includes(i.name)).map((i) => i.name);
            return bad.length > 0
                ? reply(200, { valid: false, problems: [`Not allowed: ${bad.join(", ")}`] })
                : reply(200, { valid: true, recipe: body.recipe });
        }
        case "/recipe": return reply(200, { saved: true, recipe: { ...body.recipe, recipeID: 99 } });
        default: return reply(404, { error: "not found" });
    }
};

//put the fake services back to normal between tests
function resetFakes() {
    state.recipeDown = false;
    state.nutritionDown = false;
    state.calls = [];
}

module.exports = { state, resetFakes, OPTIONS, RULES };
