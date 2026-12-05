# FoodForge Phase II

A React/Express prototype for selecting ingredients, macro goals, and food
preferences. Express validates the selections and returns them to the
frontend for confirmation.

# Requirements
- Node.js 22.13 or newer and npm (the database uses Node's built-in SQLite)
- Keep the frontend and backend folders together.

## Run
Open two terminals in the project root.
Backend:
cd backend
npm ci
npm run seed
npm start

(npm run seed must be run before the first start, and again after
catalog.js or recipes.js changes. The backend will not start on an empty database.)

Frontend:
cd frontend
npm ci
npm run dev

Open the URL printed by Vite, normally http://localhost:5173
The backend runs on port 4000. Keep both terminals running.

## Test
-Select any ingredients (at least two), proceed to optional preferences
and submit. Confirm that the page displays the server-accepted ingredients
at bottom of page.
- Try continuing with fewer than two ingredients. Confirm a validation message appears.
- Navigate backward and forward. Confirm selections are preserved.
- Submit with no macro or food preferences. Confirm successful server-accepted ingredients message.
- Stop the backend and submit. Confirm an error message appears. Restart it and submit again to confirm recovery.

## Database
FoodForge uses a SQLite database stored at `backend/recipe-service/db/foodforge.db`. The file
is not committed to git; each person builds their own copy with `npm run seed`.
No database server or extra install is needed.

Files in `backend/recipe-service/db/`:
- `schema.sql` - table definitions. Safe to run repeatedly; it only creates missing tables.
- `database.js` - `openDatabase()` opens the database with foreign keys on, creates any missing tables,
  and adds columns that older databases are missing. Use it for all database access.
- `catalog.js` - starter ingredients (by category), pantry staples, cuisines, diets, and flavors.
- `recipes.js` - starter recipes. Add or edit recipes here (instructions are at the top of the file).
- `options.js` - `getOptions(db)` builds the list of selectable options from the database.
- `search.js` - `findRecipes()` finds recipes matching the user's selections.
- `seed.js` - adds or updates everything in `catalog.js`, then adds or updates the recipes from `recipes.js`.
- `reset.js` - deletes the database file (used by `npm run db:reset`).

Commands (run from the `backend/recipe-service` folder):
- `npm run seed` - creates the database if needed and adds/updates starter data.
  Never deletes anything, including AI-generated recipes.
- `npm run db:check` - audits the database (read-only): SQLite integrity and foreign keys, recipes that use
  only staples, and diet labels that break the diet rules. Exits with an error if anything is wrong.
- `npm run db:reset` - deletes the database and rebuilds it from scratch.
  **This also deletes any saved AI-generated recipes.** Stop the backend first.

Notes:
- The database is the source of truth for the options in the app. The recipe service's `GET /options` returns them
  (`GET /api/options` through the API gateway), and `POST /recipe/search` validates selections against the database.
- Macro goal ranges are filter rules rather than records, so they live in `backend/recipe-service/config/macros.js`
  (used for both the options list and recipe search).
- Recipe macros are per serving: calories in kcal; protein, fat, and carbs in grams.
- `servings` is how many servings a recipe's ingredient quantities make (seed recipes default to 1).
  `servingSizeGrams` is about how much one serving weighs; it is worked out when every ingredient is in g or ml
  (always true for AI recipes) and is `null` otherwise, unless it is written in recipes.js.
- Recipes list every ingredient they use. Pantry staples (oil, salt, pepper, spices, sugar, etc.)
  are stored as ingredients with `isStaple = 1`. They are never shown as options, and recipe
  search ignores them (users are assumed to have them).
- Each option's `img` in `catalog.js` is a path under `frontend/public/images`. Images still needed:
  onion.svg, tomato.svg, garlic.svg, lime.svg, soy-sauce.svg, bbq-sauce.svg, broth.svg, coconut-milk.svg
  (rename the paths in `catalog.js` if the real files use different names, then run `npm run seed`).
- Each recipe has a `source` of `seed` (from recipes.js) or `ai` (AI-generated and saved).
- Diet rules: `dietExclusions` in `catalog.js` lists what each diet can't contain (seeded into `DIETEXCLUSION`).
  `npm run seed` stops if a recipe in recipes.js claims a diet one of its ingredients breaks.

## AI recipe rules
All rules live in `backend/recipe-service/db/rules.js` (the recipe service owns the data they protect).
An AI recipe is only shown and saved if:
- every ingredient is one the user selected or a pantry staple (and it uses at least 2 of the user's ingredients)
- it breaks none of the user's selected diets; its diet labels are worked out from its ingredients, not taken from the AI
- its cuisine and flavors are real options and match the user's cuisine/flavor choices, if any

The AI agent checks each draft with `POST /recipe/validate` and sends any problems back to the model to fix.
Finished recipes are saved with `POST /recipe` (checked again, written in one transaction, no duplicates),
so the next recipe search can find them. Recipes with incomplete nutrition data are shown but not saved.
If too few of the user's ingredients fit their diet, the request is refused before any AI call.
- Node prints an "SQLite is an experimental feature" warning. This is expected and harmless.

## AI assistant: mock mode and live mode
The AI agent service (`backend/ai-agent-service`, port 4004) runs in one of two modes, set by `AI_MODE`
in `backend/ai-agent-service/.env` (copy `.env.example` to `.env` first):

- `AI_MODE=mock` (the default, also used if the line is missing): **no Groq key or internet needed.** A scripted
  stand-in replaces the model. It still calls the real recipe search and USDA nutrition lookups, runs the recipe
  rules check and the nutrition math, and builds a recipe from the selected ingredients. Mock recipes are marked
  `mock: true` and are never saved to the database.
- `AI_MODE=live`: real Groq calls. Set `GROQ_API_KEY` (and `GROQ_MODEL`) in the same `.env`. The recipe and
  nutrition services must also be running (nutrition needs a USDA key in `backend/nutrition-service/.env`).

Restart the services after changing `.env`. `GET /health` on the AI service (or `/api/health` on the gateway)
shows the current mode, and the AI service prints it when it starts.

Each AI request has time limits (10 s per Groq call, 75 s per run, 90 s at the gateway), and closing or leaving
the Recipes page cancels the run so it stops using the AI.

### Automated tests
```
cd backend/ai-agent-service
npm test
```
The tests use Node's built-in test runner and fake recipe/nutrition services, so they need no running services,
Groq key, or database. They cover nutrition targets, timing and cancellation, the nutrition math, the agent in mock
mode, and the HTTP routes (API key, input validation, diet conflicts, failures).

## Current scope
Ingredient selection, preference collection, validation, and frontend-backend communication are implemented.
The app's selectable options and recipe search are served from the SQLite database.
Recipe search and AI generation are planned for Phase III.