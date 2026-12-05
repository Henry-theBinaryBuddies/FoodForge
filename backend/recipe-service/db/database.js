//opens FoodForge SQLite database

//use everywhere the backend needs the database so every connection is set up the same way
//does not delete data each run, database can be reset by running 'npm run db:reset'
//requires Node 22.13+

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DB_PATH = path.join(__dirname, "foodforge.db");
const SCHEMA_PATH = path.join(__dirname, "schema.sql");

//columns added after the first version of schema.sql.
//"CREATE TABLE IF NOT EXISTS" never changes a table that already exists, so databases made before
//these columns existed get them added here (keeps everyone's saved data, no reset needed)
const ADDED_COLUMNS = [
    ["INGREDIENT", "isStaple", "INTEGER NOT NULL DEFAULT 0 CHECK (isStaple IN (0, 1))"],
    ["CUISINE", "imageURL", "TEXT"],
    ["DIET", "imageURL", "TEXT"],
    ["FLAVORPROFILE", "imageURL", "TEXT"],
    ["RECIPE", "servings", "INTEGER NOT NULL DEFAULT 1 CHECK (servings > 0)"],
    ["RECIPE", "servingSizeGrams", "REAL CHECK (servingSizeGrams IS NULL OR servingSizeGrams > 0)"],
    ["RECIPEINGREDIENT", "lookup", "TEXT"],
];

function addMissingColumns(db) {
    for (const [table, column, definition] of ADDED_COLUMNS) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all();
        if (!columns.some((c) => c.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    }
}

//source 'user' (recipes created in the app) was added after the first version of RECIPE.
//SQLite can't change a CHECK rule on an existing table, so an old RECIPE table is rebuilt from
//schema.sql and its rows copied over (the official SQLite way; keeps everyone's saved data, no reset needed)
function allowUserSource(db) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'RECIPE'").get();
    if (sql.includes("'user'")) return;

    const schema = fs.readFileSync(SCHEMA_PATH, "utf8");
    const create = schema.match(/CREATE TABLE IF NOT EXISTS RECIPE \([\s\S]*?\r?\n\);/)[0]
        .replace("CREATE TABLE IF NOT EXISTS RECIPE (", "CREATE TABLE RECIPE_new (");
    const columns = db.prepare("PRAGMA table_info(RECIPE)").all().map((c) => c.name).join(", ");

    //foreign keys off while swapping tables, or dropping RECIPE would cascade-delete every link row
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec("BEGIN IMMEDIATE");
    try {
        db.exec(create);
        db.exec(`INSERT INTO RECIPE_new (${columns}) SELECT ${columns} FROM RECIPE`);
        db.exec("DROP TABLE RECIPE");
        db.exec("ALTER TABLE RECIPE_new RENAME TO RECIPE");
        if (db.prepare("PRAGMA foreign_key_check").all().length > 0) {
            throw new Error("RECIPE upgrade would break foreign keys");
        }
        db.exec("COMMIT");
    } catch (err) {
        db.exec("ROLLBACK");
        throw err;
    } finally {
        db.exec("PRAGMA foreign_keys = ON;");
    }
    db.exec(schema);   //dropping the old table dropped its indexes; this recreates them (all IF NOT EXISTS)
}

function openDatabase() {
    const db = new DatabaseSync(DB_PATH);
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
    addMissingColumns(db);
    allowUserSource(db);
    return db;
}

module.exports = { openDatabase, DB_PATH };
