//nutrition for recipes created in the app (POST /recipes, PUT /recipes/:id)
//the recipe service doesn't have nutrition data itself. it asks the nutrition service (service-to-service call),
//which looks foods up in USDA FoodData Central. values come back per 100 g.
//
//nutrition is stored per serving: (grams / 100 x value per 100 g), summed over ingredients, divided by servings.
//1 ml is counted as 1 g (the same rule as the AI agent's nutrition.js; close for broth, milk, sauces).

const NUTRITION_SERVICE_URL = process.env.NUTRITION_SERVICE_URL || "http://localhost:4003";
const TIMEOUT_MS = 10000;

//thrown when the nutrition service can't be reached or is down: the route answers 503 and saves nothing
class NutritionUnavailableError extends Error {}

//one ingredient's values per 100 g from the nutrition service
//returns { calories, protein, fat, carbs }, or null when USDA has no data for it (404)
async function lookupPer100g(name) {
    const url = new URL("/nutrition", NUTRITION_SERVICE_URL);
    url.searchParams.set("ingredient", name);   //builds ?ingredient=..., safely encoding spaces

    let response;
    try {
        response = await fetch(url, {
            headers: { "x-api-key": process.env.SERVICE_API_KEY },   //every internal call needs the key
            signal: AbortSignal.timeout(TIMEOUT_MS),                  //give up instead of waiting forever
        });
    } catch {
        //nothing answered: service stopped, wrong URL, or too slow
        throw new NutritionUnavailableError("The nutrition service could not be reached.");
    }

    if (response.status === 404) return null;   //no USDA match: leave this ingredient out
    if (!response.ok) {
        //401 (key mismatch), 429 (USDA rate limit), 503 (USDA down), ...
        throw new NutritionUnavailableError(`The nutrition service answered ${response.status}.`);
    }
    const data = await response.json();
    return { calories: data.calories, protein: data.protein, fat: data.fat, carbs: data.carbs };
}

//ingredients: [{ name, quantity, unit, lookup? }] with every quantity in g or ml (checkRecipe's requireWeights made sure)
//lookup: the USDA search name an AI draft used ("chicken breast"); without it the ingredient's name is used
//returns { calories, protein, fat, carbs, nutritionComplete, missing } with values PER SERVING
async function calculateNutrition(ingredients, servings) {
    //look every ingredient up at the same time instead of one after another (much faster)
    const per100g = await Promise.all(ingredients.map((ing) => lookupPer100g(ing.lookup ?? ing.name)));
    //per100g[i] belongs to ingredients[i]; it is null if there was no data

    const total = { calories: 0, protein: 0, fat: 0, carbs: 0 };
    const missing = [];   //names of ingredients with no data

    ingredients.forEach((ing, i) => {
        const data = per100g[i];
        if (data == null) {
            missing.push(ing.name);
            return;
        }

        const factor = ing.quantity / 100;

        //add each ingredient's share to the totals
        total.calories += data.calories * factor;
        total.protein += data.protein * factor;
        total.fat += data.fat * factor;
        total.carbs += data.carbs * factor;

    });

    const round1 = (value) => Math.round((value / servings) * 10) / 10;   //per serving, one decimal
    return {
        calories: Math.round(total.calories / servings),
        protein: round1(total.protein),
        fat: round1(total.fat),
        carbs: round1(total.carbs),
        nutritionComplete: missing.length === 0,
        missing,
    };
}

module.exports = { calculateNutrition, NutritionUnavailableError };
