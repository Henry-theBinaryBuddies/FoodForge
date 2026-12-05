require("dotenv").config();
const express = require("express");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yaml");
const fs = require("node:fs");
const path = require("node:path");

const { openDatabase } = require("./db/database");
const { findRecipes } = require("./db/search");

const { getOptions } = require("./db/options");
const { getRules, checkRecipe } = require("./db/rules");
const { saveAiRecipe, getRecipe, deleteRecipe, listRecipes, createRecipe, updateRecipe } = require("./db/save");
const { calculateNutrition, NutritionUnavailableError } = require("./nutrition");
const db = openDatabase();

//stop early with a clear message if the database was never seeded
if (getOptions(db).ingredients.length === 0) {
    console.error("The database has no ingredients. Run 'npm run seed' first.");
    process.exit(1);
}

const spec = YAML.parse(fs.readFileSync(path.join(__dirname, "openapi.yaml"), "utf-8"));
const app = express();
const PORT = process.env.PORT || 4001;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY;

app.use(express.json());
app.use("/docs", swaggerUi.serve, swaggerUi.setup(spec));

//health check: the only route that does not need the internal key
app.get("/health", function (req, res) {
    res.json({ status: "ok", service: "recipe-service" });
});

//INTERNAL API KEY: every route below requires the x-api-key header (set by the gateway)
app.use(function (req, res, next) {
    if (!SERVICE_API_KEY || req.get("x-api-key") !== SERVICE_API_KEY) {
        return res.status(401).json({ error: "Missing or invalid API key." });
    }
    next();
});

//everything the frontend can show as a selection (ingredients, macros, food preferences)
app.get("/options", function (req, res) {
    res.json(getOptions(db));
});

app.post("/recipe/search", function (req, res) {
    //DEFENSIVE CHECK: ENSURE JSON valid
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({
            error: "Request body must be a JSON object."
        })
    }

    const ingredients = req.body.ingredients;
    const macros = req.body.macros;
    const foodPref = req.body.foodPref;

    //current options from the database
    const recipeData = getOptions(db);

    //==================DEFENSIVE CHECKS======================
    //DEFENSIVE CHECKS: INGREDIENTS
    //Throw error if data received isn't an array
    if (!Array.isArray(ingredients)) {
        return res.status(400).json({
            error: "Ingredients must be an array."
        });
    }

    //extract each ingredients name from category, combine into one list, store unique names.
    const allowedIngredients = new Set(
        recipeData.ingredients.flatMap((category) =>
            category.items.map((item) => item.name))
    );
    //Throw error if array contains an ingredient that isn't a selectable option
    if (!ingredients.every((ingredient) => allowedIngredients.has(ingredient))) {
        return res.status(400).json({
            error: "One or more ingredients are not recognized."
        });
    }
    //Throw error if an entry is an empty string.
    if (!ingredients.every((ingredient) =>
        typeof ingredient === "string" && ingredient.trim().length > 0
    )) {
        return res.status(400).json({
            error: "Each ingredient must be a nonempty string."
        })
    }
    //Throw error if ingredients array is less than 2.
    //We cast to a new Set because it filters out duplicates.
    if (new Set(ingredients).size < 2) {
        return res.status(400).json({
            error: "Select at least two ingredients."
        })
    }

    //DEFENSIVE CHECKS: MACROS
    //Throw error if macros is not an object or null.
    if (macros === null || typeof macros !== "object" || Array.isArray(macros)) {
        return res.status(400).json({
            error: "Macros must be an object"
        });
    }
    //Throw error if macro selection not in the macro options
    for (const category of recipeData.macros) {
        const selection = macros[category.name];

        if (
            selection !== null &&
            !category.toggles.some((option) => option.name === selection)
        ) {
            return res.status(400).json({
                error: `Invalid selection for ${category.name}.`
            });
        }
    }


    //DEFENSIVE CHECKS: FOODPREF
    //Throw error is foodPref is not an object or null.
    if (
        foodPref === null ||
        typeof foodPref !== "object" ||
        Array.isArray(foodPref)
    ) {
        return res.status(400).json({
            error: "Food preferences must be an object."
        });
    }
    //Throw error if food selection not in the database options
    for (const category of recipeData.foodPref) {
        const selection = foodPref[category.name];

        if (!Array.isArray(selection)) {
            return res.status(400).json({
                error: `${category.name} must be an array.`
            });
        }

        if (!selection.every((selection) =>
            category.toggles.some((option) => option.name === selection)
        )) {
            return res.status(400).json({
                error: `Invalid selection for ${category.name}.`
            });
        }
    }

    try {
        const recipes = findRecipes(db, { ingredients, macros, foodPref });
        res.json({ recipes });
    } catch(error) {
        console.error(error);
        res.status(500).json({error: "Failed to search for recipes"});
    }


});

//==================AI RECIPE RULES (db/rules.js)======================
//the AI agent service calls these; the database rules live here, next to the data

//pantry staples and diet rules, so the agent can tell the model what it may use
app.get("/rules", function (req, res) {
    res.json(getRules(db));
});

//body: { recipe, selections: { ingredients, foodPref } }  (selections = what the user picked)
//turns selections into checkRecipe options; null if the body is malformed
function readRecipeRequest(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const { recipe, selections } = body;
    if (!selections || typeof selections !== "object" || !Array.isArray(selections.ingredients)) return null;
    const pref = (name) => (Array.isArray(selections.foodPref?.[name]) ? selections.foodPref[name] : []);
    return {
        recipe,
        options: {
            selectedIngredients: selections.ingredients.filter((name) => typeof name === "string"),
            requiredDiets: pref("Diet"),
            cuisines: pref("Cuisine"),
            flavors: pref("Flavor Profile"),
        },
    };
}

//checks a draft recipe without saving it
//200 { valid: true, recipe } with names spelled as in the database and diet labels worked out
//200 { valid: false, problems } (a bad draft is an expected answer, not a request error)
app.post("/recipe/validate", function (req, res) {
    const request = readRecipeRequest(req.body);
    if (!request) {
        return res.status(400).json({ error: "Body must be { recipe, selections: { ingredients, foodPref } }." });
    }
    const { problems, recipe } = checkRecipe(db, request.recipe, request.options);
    res.json(problems.length === 0 ? { valid: true, recipe } : { valid: false, problems });
});

//saves an AI-generated recipe (checked again here: never trust the caller)
//201 saved, 200 already in the database (nothing written), 422 breaks a rule
app.post("/recipe", function (req, res) {
    const request = readRecipeRequest(req.body);
    if (!request) {
        return res.status(400).json({ error: "Body must be { recipe, selections: { ingredients, foodPref } }." });
    }
    const { problems, recipe } = checkRecipe(db, request.recipe, { ...request.options, requireNutrition: true });
    if (problems.length > 0) {
        return res.status(422).json({ error: "The recipe breaks the FoodForge recipe rules.", problems });
    }
    try {
        const result = saveAiRecipe(db, recipe);
        res.status(result.saved ? 201 : 200).json(result);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Failed to save the recipe." });
    }
});

//create a recipe from the app's form or saves a reviewed AI recipe
app.post("/recipes", async function (req,res) {

    const { problems, recipe } = checkRecipe(db, req.body, { requireWeights: true });

    if (problems.length > 0) {
        return res.status(400).json({ error: "The recipe is not valid.", details: problems});
    }

      //real nutrition from the nutrition service; 503 and nothing saved if it's down
      let nutrition;
      try {
          nutrition = await calculateNutrition(recipe.ingredients, recipe.servings);
      } catch (err) {
          if (err instanceof NutritionUnavailableError) {
              return res.status(503).json({ error: "Nutrition data is unavailable right now, so the recipe was not saved. Please try again." });
          }
          throw err;
      }
    //who made it, ai or user
    const source = req.body.aiGenerated === true ? "ai" : "user";

    //AI recipes need complete nutrition (the same rule as before saving became the user's choice):
    //a missing ingredient makes the macros too low, and recipe search filters on them
    if (source === "ai" && !nutrition.nutritionComplete) {
        return res.status(422).json({
            error: `No nutrition data for ${nutrition.missing.join(", ")}, so this AI recipe can't be saved. ` +
                "Remove or replace those ingredients and try again.",
            missing: nutrition.missing,
        });
    }

    //AI recipes: the model reuses names a lot, so a taken name is not the user's mistake.
    //same name + same ingredients and amounts = already saved: 200 with the existing recipe (saving twice is harmless);
    //same name, different recipe = saved as "Name (2)"
    if (source === "ai") {
        const saved = saveAiRecipe(db, { ...recipe, ...nutrition });
        return res.status(saved.saved ? 201 : 200).json({
            recipe: saved.recipe,
            alreadySaved: !saved.saved,
            nutritionComplete: nutrition.nutritionComplete,
        });
    }

    //user recipes: the user chose the name, so a taken name is a 409 they can fix
    const result = createRecipe(db, { ...recipe, ...nutrition }, source);

    if (result.duplicate) {
        return res.status(409).json({ error: `A recipe named '${recipe.name}' already exists.` })
    }

    res.status(201).json({ recipe: result.recipe, nutritionComplete:
    nutrition.nutritionComplete });

});


app.get("/recipes", function (req, res) {
    res.json({ recipes: listRecipes(db) });
});

app.get("/recipes/:id", function (req, res) {

    const id = Number(req.params.id);

    if (!(Number.isInteger(id) && id > 0)) {
        return res.status(400).json({ error: "Recipe id must be a positive whole number."});
    }

    const recipe = getRecipe(db, id);

    if (recipe == null) {
        return res.status(404).json({ error: `Recipe '${id}' was not found.`});
    }

    res.json({ recipe });
});

//deletes a user or AI recipe
app.delete("/recipes/:id", function (req, res) {

    const id = Number(req.params.id);

    if (!(Number.isInteger(id) && id > 0)) {
        return res.status(400).json({ error: "Recipe id must be a positive whole number."});
    }

    const recipe = getRecipe(db, id);

    if (recipe == null) {
        return res.status(404).json({ error: `Recipe '${id}' was not found.`});
    }

    if (recipe.source === "seed") {
        return res.status(403).json({ error: `Recipe '${id}' is a starter recipe and can't be deleted.`});
    }

    deleteRecipe(db, id);

    res.status(204).end();
});

//replaces a user or AI recipe with a new version
  app.put("/recipes/:id", async function (req, res) {

      const id = Number(req.params.id);

          if (!(Number.isInteger(id) && id > 0)) {
              return res.status(400).json({ error: "Recipe id must be a positive whole number."});
          }

      const recipe = getRecipe(db, id);

      if (recipe == null) {
          return res.status(404).json({ error: `Recipe '${id}' was not found.`});
      }

      if (recipe.source === "seed") {
              return res.status(403).json({ error: `Recipe '${id}' is a starter recipe and cannot be edited.`});
      }

      const { problems, recipe: newRecipe } = checkRecipe(db, req.body, { requireWeights: true });

      if (problems.length > 0) {
          return res.status(400).json({ error: "The recipe is not valid.", details: problems});
      }

      //real nutrition from the nutrition service; 503 and nothing saved if it's down
      let nutrition;
      try {
          nutrition = await calculateNutrition(newRecipe.ingredients, newRecipe.servings);
      } catch (err) {
          if (err instanceof NutritionUnavailableError) {
              return res.status(503).json({ error: "Nutrition data is unavailable right now, so the recipe was not saved. Please try again." });
          }
          throw err;
      }

      //an AI recipe must keep complete nutrition after an edit (same rule as POST /recipes)
      if (recipe.source === "ai" && !nutrition.nutritionComplete) {
          return res.status(422).json({
              error: `No nutrition data for ${nutrition.missing.join(", ")}, so this AI recipe can't be saved. ` +
                  "Remove or replace those ingredients and try again.",
              missing: nutrition.missing,
          });
      }

      const result = updateRecipe(db, id, { ...newRecipe, ...nutrition });

      if (result.duplicate) {
              return res.status(409).json({ error: `A recipe named '${newRecipe.name}' already exists.` });
      }

      res.json({ recipe: result.recipe, nutritionComplete: nutrition.nutritionComplete});

  });


// Default route.  Should only get to here if a route
// was passed in that we don't have a handler for.  Keep
// this route as the very last handler or bad things will
// happen.
app.use(function (req, res) {
    res.status(404).json({
        error: "Endpoint not found."
    })
});

//one consistent error shape everywhere
//some errors were Express's HTML page when testing, need it to be a standard {error} shape
  app.use(function (err, req, res, next) {
      if (err.type === "entity.parse.failed") {
          return res.status(400).json({ error: "The request body is not valid JSON." });
      }
      console.error(err);
      res.status(500).json({ error: "Something went wrong in the recipe service." });
  });

// Start the server.
app.listen(PORT, function () {
    console.log("FoodForge app running at http://localhost:" + PORT);
});