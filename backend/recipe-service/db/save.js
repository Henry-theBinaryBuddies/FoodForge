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
            SELECT i.name, ri.quantity, ri.unit, ri.lookup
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

//the recipe's ingredients (name + amount), sorted and lowercased, as one comparable string.
//amounts count: a reviewed AI draft whose quantities the user changed is a different recipe
function ingredientKey(ingredients) {
    return ingredients.map((i) => `${i.name}:${i.quantity ?? ""}${i.unit ?? ""}`.toLowerCase()).sort().join("|");
}

//the id of a catalog row by its exact database name (checkRecipe already fixed the spelling)
function idOf(db, table, idColumn, name) {
    return db.prepare(`SELECT ${idColumn} AS id FROM ${table} WHERE name = ?`).get(name).id;
}

//writes one recipe row plus its ingredient, diet and flavor links; returns the new recipeID.
//shared by saveAiRecipe and createRecipe. it does NOT start a transaction:
//the caller must already be inside one, so a failure part way rolls everything back
function insertRecipeRows(db, recipe, name, source) {
    const recipeID = db.prepare(`
        INSERT INTO RECIPE
            (name, description, instructions, calories, protein, fat, carbs, cuisineID, servings, servingSizeGrams, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        name, recipe.description, recipe.instructions,
        recipe.calories, recipe.protein, recipe.fat, recipe.carbs,
        idOf(db, "CUISINE", "cuisineID", recipe.cuisine), recipe.servings, recipe.servingSizeGrams ?? null,
        source
    ).lastInsertRowid;

    insertLinks(db, recipeID, recipe);
    return recipeID;
}

//writes a recipe's ingredient, diet and flavor links (used by insertRecipeRows and updateRecipe)
function insertLinks(db, recipeID, recipe) {
    const linkIngredient = db.prepare(
        "INSERT INTO RECIPEINGREDIENT (recipeID, ingredientID, quantity, unit, lookup) VALUES (?, ?, ?, ?, ?)");
    for (const ing of recipe.ingredients) {
        linkIngredient.run(recipeID, idOf(db, "INGREDIENT", "ingredientID", ing.name), ing.quantity, ing.unit,
            ing.lookup ?? null);
    }
    const linkDiet = db.prepare("INSERT INTO RECIPEDIET (recipeID, dietID) VALUES (?, ?)");
    for (const diet of recipe.diets) linkDiet.run(recipeID, idOf(db, "DIET", "dietID", diet));
    const linkFlavor = db.prepare("INSERT INTO RECIPEFLAVOR (recipeID, flavorID) VALUES (?, ?)");
    for (const flavor of recipe.flavors) linkFlavor.run(recipeID, idOf(db, "FLAVORPROFILE", "flavorID", flavor));
}

//replaces a recipe with a new version (PUT /recipes/:id). the id, source and createdAt stay the same
//recipe- the cleaned-up recipe from checkRecipe, with nutrition filled in
//old links are deleted and the new ones written so ingredients, diets, and flavors cant go stale
//if anything fails, the old recipe is left exactly as it was
//returns { recipe } or { duplicate: true } if another recipe already has the new name
function updateRecipe(db, recipeID, recipe) {
    db.exec("BEGIN IMMEDIATE");
    try {
        //cannot take another recipe's name
        if (db.prepare("SELECT 1 FROM RECIPE WHERE name = ? AND recipeID != ?").get(recipe.name, recipeID)) {
            db.exec("ROLLBACK");
            return { duplicate: true };
        }
        db.prepare(`
            UPDATE RECIPE
            SET name = ?, description = ?, instructions = ?, calories = ?, protein = ?, fat = ?, carbs = ?,
                cuisineID = ?, servings = ?, servingSizeGrams = ?
            WHERE recipeID = ?
        `).run(
            recipe.name, recipe.description, recipe.instructions,
            recipe.calories, recipe.protein, recipe.fat, recipe.carbs,
            idOf(db, "CUISINE", "cuisineID", recipe.cuisine), recipe.servings, recipe.servingSizeGrams ?? null,
            recipeID
        );
        for (const table of ["RECIPEINGREDIENT", "RECIPEDIET", "RECIPEFLAVOR"]) {
            db.prepare(`DELETE FROM ${table} WHERE recipeID = ?`).run(recipeID);
        }
        insertLinks(db, recipeID, recipe);
        db.exec("COMMIT");
        return { recipe: getRecipe(db, recipeID) };
    } catch (err) {
        db.exec("ROLLBACK");
        throw err;
    }
}

//saves a recipe the user created or reviewed (POST /recipes)
//recipe: the cleaned-up recipe from checkRecipe, with nutrition filled in
//source: "user", or "ai" for a reviewed AI recipe
//returns { recipe } or { duplicate: true } if the name is taken (names are unique, any capitalization)
function createRecipe(db, recipe, source) {
    db.exec("BEGIN IMMEDIATE");
    try {
        if (db.prepare("SELECT 1 FROM RECIPE WHERE name = ?").get(recipe.name)) {
            db.exec("ROLLBACK");
            return { duplicate: true };
        }
        const recipeID = insertRecipeRows(db, recipe, recipe.name, source);
        db.exec("COMMIT");
        return { recipe: getRecipe(db, recipeID) };
    } catch (err) {
        db.exec("ROLLBACK");
        throw err;
    }
}

//recipe: the cleaned-up recipe from checkRecipe(..., { requireNutrition: true })
//returns { recipe, saved: true } or { recipe, saved: false, duplicate: true }
function saveAiRecipe(db, recipe) {
    db.exec("BEGIN IMMEDIATE");
    try {
        //same recipe already saved?
        const sameName = db.prepare("SELECT recipeID FROM RECIPE WHERE name = ?").get(recipe.name);
        if (sameName) {
            const existing = getRecipe(db, sameName.recipeID);
            if (ingredientKey(existing.ingredients) === ingredientKey(recipe.ingredients)) {
                db.exec("COMMIT");
                return { recipe: existing, saved: false, duplicate: true };
            }
        }

        //free name: "Name", then "Name (2)", "Name (3)", ...
        let name = recipe.name;
        for (let n = 2; db.prepare("SELECT 1 FROM RECIPE WHERE name = ?").get(name); n++) {
            name = `${recipe.name} (${n})`;
        }

        const recipeID = insertRecipeRows(db, recipe, name, "ai");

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



module.exports = { getRecipe, saveAiRecipe, createRecipe, updateRecipe, deleteRecipe, listRecipes };
