const { lookupNutrition } = require("./tools");

//Nutrition is calculated by code, not by the model: grams x USDA values per 100 g, divided by servings.
//ingredients: [{ name: "Rice", quantity: 150, unit: "g", lookup: "white rice" }, ...]
async function computeNutrition(ingredients, servings, signal) {
    //look up every ingredient at the same time (the nutrition service caches repeats)
    const lookups = await Promise.all(ingredients.map((ing) => lookupNutrition(ing.lookup, signal)));

    const total = { calories: 0, protein: 0, fat: 0, carbs: 0 };
    const sources = [];   //which USDA food each number came from, for transparency

    ingredients.forEach((ing, i) => {
        const data = lookups[i];
        if (data.error) {
            sources.push({ ingredient: ing.name, grams: ing.quantity, matchedFood: null, note: data.error });
            return;   //no data: leave this ingredient out of the totals, and say so
        }
        const factor = ing.quantity / 100;   //USDA values are per 100 g
        for (const key of Object.keys(total)) {
            total[key] += data[key] * factor;
        }
        sources.push({ ingredient: ing.name, grams: ing.quantity, matchedFood: data.matchedFood });
    });

    const perServing = (value) => Math.round((value / servings) * 10) / 10;   //one decimal
    return {
        calories: Math.round(total.calories / servings),
        protein: perServing(total.protein),
        fat: perServing(total.fat),
        carbs: perServing(total.carbs),
        sources,
    };
}

module.exports = { computeNutrition };