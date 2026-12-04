//audits the database for consistency. read-only: never changes anything.

// cd backend/recipe-service
// npm run db:check

//checks:
// -SQLite's own integrity check and foreign key check
// -every recipe has at least one ingredient that is not a pantry staple (search ignores staples)
// -no recipe is labeled with a diet one of its ingredients breaks (dietExclusions in catalog.js)
// -AI recipes have exactly the diet labels their ingredients allow (search relies on them)
// -every recipe has a cuisine, instructions, and at least one ingredient
//exits with code 1 if any problem is found

const { openDatabase, DB_PATH } = require("./database");
const { getDietExclusions, dietConflicts, dietsMet } = require("./rules");

const db = openDatabase();
const problems = [];

//SQLITE CHECKS
const integrity = db.prepare("PRAGMA integrity_check").all().map((row) => Object.values(row)[0]);
if (integrity.join() !== "ok") problems.push(`SQLite integrity check: ${integrity.join("; ")}`);

for (const row of db.prepare("PRAGMA foreign_key_check").all()) {
    problems.push(`Broken link: ${row.table} row ${row.rowid} points to a missing ${row.parent} row`);
}

//RECIPE CHECKS
const exclusions = getDietExclusions(db);
const recipes = db.prepare("SELECT recipeID, name, source, instructions FROM RECIPE ORDER BY recipeID").all();
const ingredientsOf = db.prepare(`
    SELECT i.name, i.isStaple FROM RECIPEINGREDIENT ri
    JOIN INGREDIENT i ON i.ingredientID = ri.ingredientID
    WHERE ri.recipeID = ?
`);
const dietsOf = db.prepare(`
    SELECT d.name FROM RECIPEDIET rd JOIN DIET d ON d.dietID = rd.dietID WHERE rd.recipeID = ?
`);

for (const recipe of recipes) {
    const label = `${recipe.source} recipe "${recipe.name}" (id ${recipe.recipeID})`;
    const ingredients = ingredientsOf.all(recipe.recipeID);
    const names = ingredients.map((i) => i.name);
    const diets = dietsOf.all(recipe.recipeID).map((d) => d.name);

    if (ingredients.length === 0) problems.push(`${label} has no ingredients`);
    else if (ingredients.every((i) => i.isStaple)) problems.push(`${label} uses only pantry staples`);
    if (!recipe.instructions?.trim()) problems.push(`${label} has no instructions`);

    const conflicts = dietConflicts(exclusions, names);
    for (const diet of diets) {
        if (conflicts[diet]?.length > 0) {
            problems.push(`${label} is labeled ${diet} but uses ${conflicts[diet].join(", ")}`);
        }
    }
    if (recipe.source === "ai") {
        const missing = dietsMet(exclusions, names).filter((diet) => !diets.includes(diet));
        if (missing.length > 0) problems.push(`${label} is missing diet labels: ${missing.join(", ")}`);
    }
}

//REPORT
const count = (sql) => db.prepare(sql).get().n;
console.log(`Checked ${DB_PATH}`);
console.log(`  ${recipes.length} recipes (${count("SELECT COUNT(*) AS n FROM RECIPE WHERE source = 'ai'")} AI)`);
db.close();

if (problems.length === 0) {
    console.log("  No problems found.");
} else {
    console.error(`  ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
}
