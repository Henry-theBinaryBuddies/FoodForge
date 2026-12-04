//MOCK MODE (AI_MODE=mock, the default): a stand-in for the Groq client, so the project runs without a Groq key.
//It answers the same calls agent.js makes, with scripted replies instead of a model:
//  research: searchRecipes -> getIngredientNutrition -> "DONE"
//  write:    a recipe JSON built from the user's ingredients
//Everything else is real: the recipe search, USDA lookups, the recipe service's rules check,
//nutrition math, timing, deadlines and cancellation.

//AI_MODE=live uses Groq; anything else (or nothing) is mock, so a missing setting never needs a key
function isMockMode() {
    return (process.env.AI_MODE || "mock").toLowerCase() !== "live";
}

//per-serving amounts and USDA search names for common ingredients; others get 100 g of their own name
const AMOUNTS = {
    Chicken: [150, "g", "chicken breast"], Beef: [150, "g", "beef sirloin"], Hamburger: [150, "g", "ground beef"],
    Pork: [150, "g", "pork loin"], Fish: [150, "g", "cod"], Tuna: [120, "g", "tuna"], Tofu: [150, "g", "firm tofu"],
    Eggs: [100, "g", "egg"], Beans: [100, "g", "black beans"], Nuts: [30, "g", "almonds"],
    Rice: [75, "g", "white rice"], Pasta: [85, "g", "pasta"], Oats: [50, "g", "rolled oats"],
    Bread: [60, "g", "whole wheat bread"], Tortillas: [60, "g", "flour tortilla"],
    Potatoes: [200, "g", "potato"], "Sweet Potatoes": [200, "g", "sweet potato"], Tomatoes: [100, "g", "tomato"],
    Garlic: [5, "g", "garlic"], Onion: [60, "g", "onion"],
    Milk: [200, "ml", "whole milk"], Cheese: [30, "g", "cheddar cheese"], Butter: [10, "g", "butter"],
    Cream: [30, "ml", "heavy cream"], "Coconut Milk": [100, "ml", "coconut milk"],
    "Soy Sauce": [15, "ml", "soy sauce"], "BBQ Sauce": [30, "ml", "barbecue sauce"], Broth: [200, "ml", "chicken broth"],
};
const SERVINGS = 2;

//the scripted recipe, using the user's ingredients that fit their diets (+ olive oil and salt)
//rules: { selections, ingredientNames } as passed to runAgent; allowed: getAllowedValues()
function buildMockRecipe({ selections, ingredientNames }, allowed) {
    const main = selections.ingredients.filter((name) => ingredientNames.includes(name)).slice(0, 4);
    const staples = ["Olive Oil", "Salt"].filter((name) => ingredientNames.includes(name));
    const amounts = { ...AMOUNTS, "Olive Oil": [10, "ml", "olive oil"], Salt: [2, "g", "salt"] };

    const ingredients = [...main, ...staples].map((name) => {
        const [perServing, unit, lookup] = amounts[name] ?? [100, "g", name.toLowerCase()];
        return { name, quantity: perServing * SERVINGS, unit, lookup };
    });
    const pick = (category, list) => selections.foodPref[category]?.[0] ?? list[0];

    return {
        name: `${main.join(", ").replace(/, ([^,]*)$/, " & $1")} Skillet`,
        description: `A simple one-pan skillet of ${main.join(", ").toLowerCase()} (sample recipe from mock mode).`,
        cuisine: pick("Cuisine", allowed.cuisines),
        diets: selections.foodPref.Diet ?? [],   //the recipe service works out the real labels
        flavors: [pick("Flavor Profile", allowed.flavors)],
        servings: SERVINGS,
        ingredients,
        instructions: "1. Prepare and chop the ingredients. 2. Heat the oil in a large pan over medium heat. " +
            "3. Cook the ingredients that take longest first, then add the rest. " +
            "4. Season with salt, stir until everything is cooked through, and serve.",
    };
}

//a reply in the same shape the Groq SDK returns
function reply(message, finishReason) {
    return { choices: [{ message: { role: "assistant", content: null, ...message }, finish_reason: finishReason }] };
}

function toolCall(id, name, args) {
    return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

//returns an object with the one method agent.js uses: chat.completions.create(body, { signal })
function createMockGroq(rules, allowed) {
    const recipe = buildMockRecipe(rules, allowed);

    async function create(body, { signal } = {}) {
        signal?.throwIfAborted();   //out of time or cancelled: behave like an aborted Groq call

        //write phase (JSON requested): the recipe
        if (body.response_format) {
            return reply({ content: JSON.stringify(recipe) }, "stop");
        }

        //research phase: the next step depends on how many tool results the conversation has
        const toolResults = body.messages.filter((m) => m.role === "tool").length;
        if (toolResults === 0) {
            const userIngredients = recipe.ingredients.map((i) => i.name).filter((n) => rules.selections.ingredients.includes(n));
            return reply({ tool_calls: [toolCall("mock-1", "searchRecipes", { ingredients: userIngredients })] }, "tool_calls");
        }
        if (toolResults === 1) {
            const lookups = recipe.ingredients.map((i) => i.lookup);
            return reply({ tool_calls: [toolCall("mock-2", "getIngredientNutrition", { ingredients: lookups })] }, "tool_calls");
        }
        return reply({ content: "DONE" }, "stop");
    }

    return { chat: { completions: { create } } };
}

module.exports = { isMockMode, createMockGroq };
