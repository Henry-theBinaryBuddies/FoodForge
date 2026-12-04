//saves AI-generated recipes, keeping the database consistent:
// -the recipe and all of its ingredient, diet, and flavor links are written in ONE transaction,
//  so a failure part way never leaves a half-saved recipe
// -the recipe must already have passed checkRecipe() (db/rules.js), so every name is a real database name
// -same name AND same ingredients as a recipe already saved: nothing is written, the existing one is returned
//  (the AI often re-creates a recipe it found with its searchRecipes tool)
// -same name, different recipe: saved under a free name, e.g. "Chicken Fried Rice (2)"

//one recipe in the same shape as findRecipes() in search.js returns
function getRecipe(db, recipeID) {
    const row = db.prepare(`
        SELECT r.recipeID, r.name, r.description, r.instructions,
               r.calories, r.protein, r.fat, r.carbs, r.servings, r.servingSizeGrams, r.source,
               c.name AS cuisine
        FROM RECIPE r
        JOIN CUISINE c ON c.cuisineID = r.cuisineID
        WHERE r.recipeID = ?
    `).get(recipeID);
    if (!row) return null;

    return {
        ...row,
        ingredients: db.prepare(`
            SELECT i.name, ri.quantity, ri.unit
            FROM RECIPEINGREDIENT ri
            JOIN INGREDIENT i ON i.ingredientID = ri.ingredientID
            WHERE ri.recipeID = ?
        `).all(recipeID),
        diets: db.prepare(`
            SELECT d.name FROM RECIPEDIET rd JOIN DIET d ON d.dietID = rd.dietID
            WHERE rd.recipeID = ? ORDER BY d.dietID
        `).all(recipeID).map((d) => d.name),
        flavors: db.prepare(`
            SELECT f.name FROM RECIPEFLAVOR rf JOIN FLAVORPROFILE f ON f.flavorID = rf.flavorID
            WHERE rf.recipeID = ? ORDER BY f.flavorID
        `).all(recipeID).map((f) => f.name),
    };
}

//the recipe's ingredient names, sorted and lowercased, as one comparable string
function ingredientKey(names) {
    return names.map((name) => name.toLowerCase()).sort().join("|");
}

//recipe: the cleaned-up recipe from checkRecipe(..., { requireNutrition: true })
//returns { recipe, saved: true } or { recipe, saved: false, duplicate: true }
function saveAiRecipe(db, recipe) {
    const idOf = (table, idColumn, name) =>
        db.prepare(`SELECT ${idColumn} AS id FROM ${table} WHERE name = ?`).get(name).id;

    db.exec("BEGIN IMMEDIATE");
    try {
        //same recipe already saved?
        const sameName = db.prepare("SELECT recipeID FROM RECIPE WHERE name = ?").get(recipe.name);
        if (sameName) {
            const existing = getRecipe(db, sameName.recipeID);
            if (ingredientKey(existing.ingredients.map((i) => i.name)) ===
                ingredientKey(recipe.ingredients.map((i) => i.name))) {
                db.exec("COMMIT");
                return { recipe: existing, saved: false, duplicate: true };
            }
        }

        //free name: "Name", then "Name (2)", "Name (3)", ...
        let name = recipe.name;
        for (let n = 2; db.prepare("SELECT 1 FROM RECIPE WHERE name = ?").get(name); n++) {
            name = `${recipe.name} (${n})`;
        }

        const recipeID = db.prepare(`
            INSERT INTO RECIPE
                (name, description, instructions, calories, protein, fat, carbs, cuisineID, servings, servingSizeGrams, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai')
        `).run(
            name, recipe.description, recipe.instructions,
            recipe.calories, recipe.protein, recipe.fat, recipe.carbs,
            idOf("CUISINE", "cuisineID", recipe.cuisine), recipe.servings, recipe.servingSizeGrams ?? null
        ).lastInsertRowid;

        const linkIngredient = db.prepare(
            "INSERT INTO RECIPEINGREDIENT (recipeID, ingredientID, quantity, unit) VALUES (?, ?, ?, ?)");
        for (const ing of recipe.ingredients) {
            linkIngredient.run(recipeID, idOf("INGREDIENT", "ingredientID", ing.name), ing.quantity, ing.unit);
        }
        const linkDiet = db.prepare("INSERT INTO RECIPEDIET (recipeID, dietID) VALUES (?, ?)");
        for (const diet of recipe.diets) linkDiet.run(recipeID, idOf("DIET", "dietID", diet));
        const linkFlavor = db.prepare("INSERT INTO RECIPEFLAVOR (recipeID, flavorID) VALUES (?, ?)");
        for (const flavor of recipe.flavors) linkFlavor.run(recipeID, idOf("FLAVORPROFILE", "flavorID", flavor));

        db.exec("COMMIT");
        return { recipe: getRecipe(db, recipeID), saved: true };
    } catch (err) {
        db.exec("ROLLBACK");
        throw err;
    }
}

//deletes one recipe
function deleteRecipe(db, recipeID) {
    db.prepare("DELETE FROM RECIPE WHERE recipeID = ?").run(recipeID);
}

//lists every recipe
function listRecipes(db) {
    const rows = db.prepare("SELECT recipeID FROM RECIPE ORDER BY createdAt DESC, recipeID DESC").all();

    return rows.map((row) => getRecipe(db, row.recipeID));
}



module.exports = { getRecipe, saveAiRecipe, deleteRecipe, listRecipes };
