//HANDLERS: the code that actually runs when the model asks for a tool.
//Each one calls another microservice over HTTP, never its database.

const SERVICE_TIMEOUT_MS = 10000;   //one call to our recipe or nutrition service

//fetch to one of our services: gives up after 10 s, or sooner if the run's deadline signal fires
function callService(url, options = {}, signal) {
    const limits = [AbortSignal.timeout(SERVICE_TIMEOUT_MS)];
    if (signal) limits.push(signal);
    return fetch(url, { ...options, signal: AbortSignal.any(limits) });
}

async function getToolSchemas() {
    const { ingredients } = await getAllowedValues();

    return [
        {
            type: "function",
            function: {
                name: "searchRecipes",
                description: "Search the FoodForge recipe database for recipes using the given ingredients.",
                parameters: {
                    type: "object",
                    properties: {
                        ingredients: {
                            type: "array",
                            items: { type: "string", enum: ingredients },
                            description: "Ingredient names. Use only names from the allowed list, spelled exactly.",
                        },
                    },
                    required: ["ingredients"],
                },
            },
        },

        {
            type: "function",
            function: {
                name: "getIngredientNutrition",
                description: "Look up real nutrition data (calories, protein, fat and carbs per 100 g of raw or dry food) for several ingredients at once. Use it to estimate the nutrition of a recipe you create.",
                parameters: {
                    type: "object",
                    properties: {
                        ingredients: {
                            type: "array",
                            items: { type: "string" },
                            maxItems: 10,   //guardrail: at most 10 lookups per call
                            description: "Specific, common food names, e.g. ['chicken breast', 'white rice', 'olive oil']",
                        },
                    },
                    required: ["ingredients"],
                },
            },
        },
    ];
}

//a failed tool returns { error } to the model so it can carry on;
//only when the whole run is out of time (signal aborted) does it throw and stop the run
async function searchRecipes({ ingredients }, { signal } = {}) {
    const url = (process.env.RECIPE_SERVICE_URL || "http://localhost:4001") + "/recipe/search";

    try {
        const response = await callService(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": process.env.SERVICE_API_KEY,
            },
            //the recipe service requires every category, so send "no preference" for the rest
            body: JSON.stringify({
                ingredients,
                macros: { Calories: null, Protein: null, Fat: null, Carbohydrates: null },
                foodPref: { Cuisine: [], Diet: [], "Flavor Profile": [] },
            }),
        }, signal);
        return await response.json();
    } catch (err) {
        if (signal?.aborted) throw err;   //the whole run is out of time: stop
        return { error: "Recipe search is unavailable right now. Create a new recipe instead." };
    }
}

//looks up every ingredient at the same time (Promise.all), so one tool call = one model round
async function getIngredientNutrition({ ingredients }, { signal } = {}) {
    const results = await Promise.all(ingredients.slice(0, 10).map((name) => lookupNutrition(name, signal)));
    //only the fields the model uses (every result is resent on later calls, so extra fields cost tokens)
    const foods = results.map(({ ingredient, matchedFood, calories, protein, fat, carbs, error }) =>
        error ? { ingredient, error } : { ingredient, matchedFood, calories, protein, fat, carbs });
    return { per: "100g", foods };
}

async function lookupNutrition(ingredient, signal) {
    const url = new URL("/nutrition", process.env.NUTRITION_SERVICE_URL || "http://localhost:4003");
    url.searchParams.set("ingredient", ingredient);   //builds ?ingredient=..., safely encoding spaces

    try {
        const response = await callService(url, {
            headers: { "x-api-key": process.env.SERVICE_API_KEY },
        }, signal);
        //errors don't say which ingredient they belong to, so always include it
        return { ingredient, ...(await response.json()) };
    } catch (err) {
        if (signal?.aborted) throw err;   //the whole run is out of time: stop
        return { ingredient, error: "Nutrition lookup timed out or the service is unavailable." };
    }
}

//The exact values the app accepts, from the recipe service's GET /options.
//Loaded the first time, then reused. If the recipe service is down this throws, and the next call tries again.
let allowed;

async function getAllowedValues() {
    if (allowed) return allowed;

    const url = (process.env.RECIPE_SERVICE_URL || "http://localhost:4001") + "/options";
    const response = await callService(url, {
        headers: { "x-api-key": process.env.SERVICE_API_KEY },
    });
    if (!response.ok) throw new Error(`Recipe service /options returned ${response.status}`);
    const data = await response.json();

    //pantry staples and diet rules (db/rules.js in the recipe service)
    const rulesResponse = await callService(recipeServiceUrl("/rules"), {
        headers: { "x-api-key": process.env.SERVICE_API_KEY },
    });
    if (!rulesResponse.ok) throw new Error(`Recipe service /rules returned ${rulesResponse.status}`);
    const rules = await rulesResponse.json();

    //foodPref is a list of categories, each with toggles: [{ name: "Italian" }, ...]
    const prefNames = (category) =>
        data.foodPref.find((c) => c.name === category).toggles.map((t) => t.name);

    allowed = {
        ingredients: data.ingredients.flatMap((category) => category.items.map((item) => item.name)),
        cuisines: prefNames("Cuisine"),
        diets: prefNames("Diet"),
        flavors: prefNames("Flavor Profile"),
        //{ Calories: { Low: "<400", Medium: "400-599", ... }, Protein: { ... }, ... }
        macros: Object.fromEntries(
            data.macros.map((m) => [m.name, Object.fromEntries(m.toggles.map((t) => [t.name, t.description]))])
        ),
        staples: rules.staples,                 //["Oil", "Salt", ...] usable in any recipe
        dietExclusions: rules.dietExclusions,   //{ Vegan: ["Beef", "Cheese", ...], ... }
        minSelectedUsed: rules.minSelectedUsed, //a recipe must use at least this many of the user's ingredients
    };
    return allowed;
}

//RECIPE RULES: ingredient/staple enforcement, dietary validation, and saving are done by the
//recipe service (it owns the database the rules protect). selections = { ingredients, foodPref } from the user.

function recipeServiceUrl(path) {
    return (process.env.RECIPE_SERVICE_URL || "http://localhost:4001") + path;
}

function postToRecipeService(path, body, signal) {
    return callService(recipeServiceUrl(path), {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": process.env.SERVICE_API_KEY },
        body: JSON.stringify(body),
    }, signal);
}

//checks a draft recipe against the rules
//returns { valid: true, recipe } (names spelled as in the database, correct diet labels)
//     or { valid: false, problems: ["...", ...] } (written so the model can fix them)
//throws if the recipe service can't be reached: a recipe that wasn't checked is never shown or saved
async function validateRecipe(recipe, selections, signal) {
    const response = await postToRecipeService("/recipe/validate", { recipe, selections }, signal);
    if (!response.ok) throw new Error(`Recipe service /recipe/validate returned ${response.status}`);
    return await response.json();
}

//saves a finished recipe to the database (the recipe service checks it again first)
//returns { saved: true, recipe } (new), { saved: false, duplicate: true, recipe } (already there),
//     or { saved: false, error } (not saved; the caller can still show the recipe)
async function saveRecipe(recipe, selections, signal) {
    try {
        const response = await postToRecipeService("/recipe", { recipe, selections }, signal);
        const body = await response.json();
        if (!response.ok) {
            console.error("Recipe not saved:", body.error, body.problems ?? "");
            return { saved: false, error: body.error };
        }
        return body;
    } catch (err) {
        console.error("Recipe not saved:", err.message);
        return { saved: false, error: "The recipe service could not be reached." };
    }
}

const toolHandlers = { searchRecipes, getIngredientNutrition };

module.exports = { getToolSchemas, toolHandlers, getAllowedValues, lookupNutrition, validateRecipe, saveRecipe };
