//RECIPE RULES: ingredient/staple enforcement, dietary validation, and the checks a recipe must pass
//before it can be saved. The recipe service owns these rules because it owns the data they protect.

//used by:
// -POST /recipe/validate (the AI agent checks its draft and gets back a list of problems to fix)
// -POST /recipe          (saving an AI recipe: checked again here, the caller is never trusted)
// -seed.js              (a seed recipe may not claim a diet it breaks)
// -check.js             (npm run db:check audits the whole database)

//the rules:
// 1. every ingredient must be a FoodForge ingredient (a selectable one or a pantry staple), spelled as in the database
// 2. every ingredient that is not a pantry staple must be one the user selected (staples are assumed on hand)
// 3. the recipe must use at least MIN_SELECTED_USED of the user's selected ingredients
// 4. no diet the user selected may be broken (DIETEXCLUSION lists what each diet can't contain)
// 5. diet labels are worked out from the ingredients, never trusted from the AI: a recipe gets
//    exactly the diets none of its ingredients break, so recipe search finds it under the right diets
// 6. cuisine, flavors, diets must exist; if the user picked cuisines/flavors, the recipe must match one,
//    so the saved recipe shows up for the same search next time

const MIN_SELECTED_USED = 2;
const MAX_INGREDIENTS = 20;

//ingredient rows by lowercase name: { ingredientID, name (as spelled in the database), isStaple }
function ingredientIndex(db) {
    const rows = db.prepare("SELECT ingredientID, name, isStaple FROM INGREDIENT").all();
    return new Map(rows.map((row) => [row.name.toLowerCase(), row]));
}

//{ Vegan: ["Beef", "Cheese", ...], ... } every diet appears, even one with no exclusions
function getDietExclusions(db) {
    const exclusions = Object.fromEntries(
        db.prepare("SELECT name FROM DIET ORDER BY dietID").all().map((d) => [d.name, []])
    );
    const rows = db.prepare(`
        SELECT d.name AS diet, i.name AS ingredient
        FROM DIETEXCLUSION x
        JOIN DIET d ON d.dietID = x.dietID
        JOIN INGREDIENT i ON i.ingredientID = x.ingredientID
        ORDER BY d.dietID, i.ingredientID
    `).all();
    for (const row of rows) exclusions[row.diet].push(row.ingredient);
    return exclusions;
}

//GET /rules: what the AI agent needs to write a recipe that will pass
function getRules(db) {
    return {
        staples: db.prepare("SELECT name FROM INGREDIENT WHERE isStaple = 1 ORDER BY ingredientID")
            .all().map((row) => row.name),
        dietExclusions: getDietExclusions(db),
        minSelectedUsed: MIN_SELECTED_USED,
    };
}

//for a list of ingredient names: { Vegan: ["Cheese"], Vegetarian: [], ... } (empty list = diet is met)
function dietConflicts(exclusions, ingredientNames) {
    const used = new Set(ingredientNames.map((name) => name.toLowerCase()));
    return Object.fromEntries(
        Object.entries(exclusions).map(([diet, banned]) =>
            [diet, banned.filter((name) => used.has(name.toLowerCase()))])
    );
}

//the diets a list of ingredients meets
function dietsMet(exclusions, ingredientNames) {
    return Object.entries(dietConflicts(exclusions, ingredientNames))
        .filter(([, conflicts]) => conflicts.length === 0)
        .map(([diet]) => diet);
}

//SERVING SIZE: about how much one serving weighs, in grams
//total weight of the ingredients / servings, rounded to the nearest gram. ml counts as grams
//(close enough for a serving size: water, broth, milk are ~1 g/ml; oil is 0.92)
//null when any ingredient has no quantity or a unit like "cup" or "whole" (can't be weighed);
//every AI recipe is in g or ml, so it always gets one
const WEIGHED_UNITS = new Set(["g", "ml"]);

function servingSizeGrams(ingredients, servings) {
    if (ingredients.length === 0 || !Number.isInteger(servings) || servings < 1) return null;
    const weighed = ingredients.every((ing) =>
        typeof ing.quantity === "number" && ing.quantity > 0 && WEIGHED_UNITS.has(ing.unit?.toLowerCase()));
    if (!weighed) return null;
    const total = ingredients.reduce((sum, ing) => sum + ing.quantity, 0);
    return Math.round(total / servings);
}

const isNonEmptyString = (value, max) =>
    typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
const isNonNegativeNumber = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

//checks one recipe. returns { problems: [...], recipe } where recipe is cleaned up:
//ingredient names spelled as in the database, diets worked out from the ingredients, text trimmed.
//problems are written for the AI model to read and fix, so they say what to do, not just what is wrong.
//
//recipe:  { name, description, instructions, cuisine, diets, flavors, servings,
//           ingredients: [{ name, quantity, unit }], calories, protein, fat, carbs }
//options: selectedIngredients - the user's ingredients (null = don't enforce, e.g. seed recipes)
//         requiredDiets, cuisines, flavors - the user's food preferences ([] = no preference)
//         requireNutrition - true when saving (macros must be present)
//         requireWeights - true for user recipes: every ingredient needs a quantity in g or ml,
//                          so the server can calculate nutrition (1 ml is counted as 1 g)
function checkRecipe(db, recipe, options = {}) {
    const {
        selectedIngredients = null,
        requiredDiets = [],
        cuisines = [],
        flavors = [],
        requireNutrition = false,
        requireWeights = false,
    } = options;
    const problems = [];

    if (!recipe || typeof recipe !== "object" || Array.isArray(recipe)) {
        return { problems: ["The recipe must be a JSON object."], recipe: null };
    }

    //TEXT FIELDS
    if (!isNonEmptyString(recipe.name, 100)) problems.push("name: must be 1-100 characters.");
    if (recipe.description != null && typeof recipe.description !== "string") {
        problems.push("description: must be a string.");
    }
    if (!isNonEmptyString(recipe.instructions, 5000)) problems.push("instructions: must be 1-5000 characters.");
    const servings = recipe.servings ?? 1;
    if (!Number.isInteger(servings) || servings < 1 || servings > 12) {
        problems.push("servings: must be a whole number from 1 to 12.");
    }

    //INGREDIENTS (rules 1-3)
    const index = ingredientIndex(db);
    const selected = selectedIngredients && new Set(selectedIngredients.map((name) => name.toLowerCase()));
    const staples = [...index.values()].filter((row) => row.isStaple).map((row) => row.name);
    const ingredients = [];
    const seen = new Set();

    if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length === 0) {
        problems.push("ingredients: must be a non-empty array.");
    } else if (recipe.ingredients.length > MAX_INGREDIENTS) {
        problems.push(`ingredients: at most ${MAX_INGREDIENTS} ingredients.`);
    } else {
        for (const [i, ing] of recipe.ingredients.entries()) {
            const where = `ingredients.${i}`;
            if (!ing || typeof ing.name !== "string" || ing.name.trim() === "") {
                problems.push(`${where}.name: required.`);
                continue;
            }
            const row = index.get(ing.name.trim().toLowerCase());

            if (!row) {
                problems.push(
                    `${where}: "${ing.name}" is not an available ingredient. Use only the user's ingredients` +
                    (selectedIngredients ? ` (${selectedIngredients.join(", ")})` : "") +
                    ` or these pantry staples: ${staples.join(", ")}. Remove it or replace it.`
                );
                continue;
            }
            if (selected && !row.isStaple && !selected.has(row.name.toLowerCase())) {
                problems.push(
                    `${where}: "${row.name}" was not selected by the user, and it is not a pantry staple. ` +
                    "Remove it or replace it with one of the user's ingredients."
                );
                continue;
            }
            if (seen.has(row.ingredientID)) {
                problems.push(`${where}: "${row.name}" is listed more than once. Combine it into one entry.`);
                continue;
            }
            seen.add(row.ingredientID);

            if (ing.quantity != null && !(isNonNegativeNumber(ing.quantity) && ing.quantity > 0)) {
                problems.push(`${where}.quantity: must be a positive number.`);
            }
            if (ing.unit != null && !isNonEmptyString(ing.unit, 20)) {
                problems.push(`${where}.unit: must be 1-20 characters.`);
            }
            if (requireWeights && !(typeof ing.quantity === "number" && ing.quantity > 0 &&
                    WEIGHED_UNITS.has(typeof ing.unit === "string" ? ing.unit.trim().toLowerCase() : ""))) {
                problems.push(`${where}: "${row.name}" needs a quantity in g or ml.`);
            }
            ingredients.push({
                ingredientID: row.ingredientID,
                name: row.name,
                quantity: ing.quantity ?? null,
                unit: ing.unit?.trim() ?? null,
                //optional USDA search name (AI drafts send the one they used), so saved nutrition
                //matches the draft; anything that isn't a short string is ignored
                lookup: isNonEmptyString(ing.lookup, 100) ? ing.lookup.trim() : null,
                isStaple: row.isStaple === 1,
            });
        }

        const mainIngredients = ingredients.filter((ing) => !ing.isStaple);
        if (mainIngredients.length === 0) {
            problems.push("ingredients: a recipe needs at least one ingredient that is not a pantry staple.");
        }
        if (selected) {
            const needed = Math.min(MIN_SELECTED_USED, selected.size);
            if (mainIngredients.length < needed) {
                problems.push(
                    `ingredients: build the recipe around the user's ingredients. Use at least ${needed} of: ` +
                    `${selectedIngredients.join(", ")}.`
                );
            }
        }
    }

    //DIETS (rules 4-5)
    const exclusions = getDietExclusions(db);
    const names = ingredients.map((ing) => ing.name);
    const conflicts = dietConflicts(exclusions, names);

    for (const diet of requiredDiets) {
        if (!(diet in exclusions)) {
            problems.push(`diets: "${diet}" is not a FoodForge diet.`);
        } else if (conflicts[diet].length > 0) {
            problems.push(
                `The user requires ${diet}, but ${conflicts[diet].join(", ")} ` +
                `${conflicts[diet].length === 1 ? "is" : "are"} not ${diet}. Remove or replace ` +
                `${conflicts[diet].length === 1 ? "it" : "them"}.`
            );
        }
    }
    if (recipe.diets != null && !Array.isArray(recipe.diets)) problems.push("diets: must be an array.");
    for (const diet of Array.isArray(recipe.diets) ? recipe.diets : []) {
        if (!(diet in exclusions)) problems.push(`diets: "${diet}" is not a FoodForge diet.`);
    }
    const diets = dietsMet(exclusions, names);

    //CUISINE AND FLAVORS (rule 6)
    const knownCuisines = db.prepare("SELECT name FROM CUISINE").all().map((row) => row.name);
    const knownFlavors = db.prepare("SELECT name FROM FLAVORPROFILE").all().map((row) => row.name);
    const canonical = (list, value) =>
        typeof value === "string" ? list.find((name) => name.toLowerCase() === value.trim().toLowerCase()) : undefined;

    const cuisine = canonical(knownCuisines, recipe.cuisine);
    if (!cuisine) {
        problems.push(`cuisine: must be one of ${knownCuisines.join(", ")}.`);
    } else if (cuisines.length > 0 && !cuisines.some((c) => c.toLowerCase() === cuisine.toLowerCase())) {
        problems.push(`cuisine: the user asked for ${cuisines.join(" or ")}, not ${cuisine}.`);
    }

    const recipeFlavors = [];
    if (recipe.flavors != null && !Array.isArray(recipe.flavors)) problems.push("flavors: must be an array.");
    for (const flavor of Array.isArray(recipe.flavors) ? recipe.flavors : []) {
        const name = canonical(knownFlavors, flavor);
        if (!name) problems.push(`flavors: "${flavor}" is not a FoodForge flavor.`);
        else if (!recipeFlavors.includes(name)) recipeFlavors.push(name);
    }
    if (flavors.length > 0 && !recipeFlavors.some((f) => flavors.some((want) => want.toLowerCase() === f.toLowerCase()))) {
        problems.push(`flavors: the user asked for ${flavors.join(" or ")}; the recipe must have at least one of them.`);
    }

    //NUTRITION (only when saving: the AI agent's code calculates it after the draft passes)
    if (requireNutrition) {
        for (const field of ["calories", "protein", "fat", "carbs"]) {
            if (!isNonNegativeNumber(recipe[field])) problems.push(`${field}: must be a number 0 or greater.`);
        }
    }

    return {
        problems,
        recipe: {
            name: typeof recipe.name === "string" ? recipe.name.trim() : recipe.name,
            description: typeof recipe.description === "string" ? recipe.description.trim() : null,
            instructions: typeof recipe.instructions === "string" ? recipe.instructions.trim() : recipe.instructions,
            cuisine,
            diets,
            flavors: recipeFlavors,
            servings,
            servingSizeGrams: servingSizeGrams(ingredients, servings),
            ingredients: ingredients.map(({ name, quantity, unit, lookup }) =>
                ({ name, quantity, unit, ...(lookup && { lookup }) })),
            ...(requireNutrition && {
                calories: Math.round(recipe.calories),
                protein: recipe.protein,
                fat: recipe.fat,
                carbs: recipe.carbs,
            }),
        },
    };
}

module.exports = {
    MIN_SELECTED_USED,
    getRules,
    getDietExclusions,
    dietConflicts,
    dietsMet,
    servingSizeGrams,
    checkRecipe,
};
