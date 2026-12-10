# FoodForge

<img src="frontend/public/images/logo.webp" alt="FoodForge logo" width="200">

**Group:** Hungry, Hungry Hippos · **Group number:** 1 <br>
**Members:** Abby Hinds · Henry Rudolph · Nic Ferencko <br>
**Demo video:** `docs/HungryHungryHippos_demo.mp4` · **Slides:** `docs/HungryHungryHippos_slides.pdf`

## 1. Overview

**Problem.** People often have a few ingredients at home and no idea what to make with them, especially when
they also have a diet (vegan, gluten-free, ...) or a nutrition goal (high protein, low calorie).

**Target users.** Home cooks with limited time to plan meals who want suggestions based on the ingredients they
already have, their nutrition goals, and their food preferences.

**What FoodForge does.** The user picks the ingredients they have, optional macro goals, and food preferences
(cuisine, diet, flavor). FoodForge finds matching recipes in its database, and an AI agent can create a new recipe
from those ingredients that follows the user's diets, with nutrition calculated from real USDA data.
Users can save, edit and delete their own recipes in the Recipe Library.

### Feature status

| Feature (Phase II priority) | Status | Notes |
|---|---|---|
| Ingredient selection (Core) | Implemented | Categorized image cards; options come from the database |
| Macro and food preference selection (Core) | Implemented | Optional macro goals, cuisines, diets and flavors |
| Input validation (Core) | Implemented | Client-side and server-side; every selection must be a real option |
| Database-backed recipe search (Core) | Implemented | SQLite; up to 4 matches; pantry staples are ignored |
| Recipe results (Core) | Implemented | Ingredients, quantities, instructions and nutrition per serving |
| AI fallback and recipe storage (Core) | Implemented, changed | The AI agent creates a draft; it is saved only when the user reviews it and clicks Save (see feedback below) |
| Saved / downloadable favorites (Optional) | Partially Implemented | The Recipe Library saves recipes (create, view, edit, delete); no download |
| Custom ingredient entry (Optional) | Deferred | Ingredients are picked from the database so recipe search and diet rules stay reliable |
| Recipe substitutions and scaling (Optional) | Deferred | Users can edit servings and amounts in the Library; no automatic substitutions |
| Nutrition from USDA FoodData Central (new) | Implemented | External API, wrapped by the nutrition service |

### Phase II feedback response

| Feedback | How we addressed it |
|---|---|
| Name the AI provider; validation and retries depend on its output format | We use Groq (`groq-sdk`, model in `GROQ_MODEL`). The final answer is JSON, validated with zod and the recipe rules; problems are sent back to the model to fix (up to 3 attempts at the final recipe; at most 5 tool-calling rounds) |
| Plan the AI fallback as tool calls into the recipe data | The AI agent has two tools: `searchRecipes` (recipe service) and `getIngredientNutrition` (nutrition service), both called through their APIs with `x-api-key` |
| Use one endpoint naming scheme (`/api/recipe` vs `/api/recipes`) | Saved recipes use the plural resource `/api/recipes` and `/api/recipes/:id` for all CRUD. Search stays `POST /api/recipe/search` because it is an action that takes the user's selections in the body, not a stored resource; it does not create anything |
| Have the backend own its data instead of reading `frontend/src/data/data.json` | `data.json` was removed. All options and recipes live in the recipe service's SQLite database (seeded from `backend/recipe-service/db/catalog.js` and `recipes.js`), and React gets them from `GET /api/options` |
| Compress the food images or leave them out of the zip (136 MB) | Images were converted to WebP: `frontend/public/images` is now 2.8 MB. The ZIP excludes `node_modules/` and build folders (`dist/`) |
| Instructor: automatically saving AI recipes does not count as Create; users should review a generated recipe before it is saved | The AI agent no longer saves anything. The user reviews and edits the draft, and Save sends `POST /api/recipes` (201). The Recipe Library adds view, edit (PUT) and delete (with confirmation) |
| Instructor: the review step must be editable and validated | The draft form has client-side checks, and the recipe service validates every field (400 with a `details` list) |

## 2. Architecture

### Service catalog

| Service | Port | Responsibility | Data it owns | Calls | Owner |
|---|---|---|---|---|---|
| React frontend | 5173 | User interface (6 pages: Home, About, Recipes, Recipe Library, recipe detail, create/edit) | None | API Gateway only | Henry |
| API Gateway | 3000 | Single public entry point; adds the internal key; `/api/health` | None | All three services | Nic |
| Recipe service | 4001 | Recipes, options, recipe rules, CRUD | SQLite database (recipes, ingredients, cuisines, diets, flavors) | Nutrition service | Abby |
| Nutrition service | 4003 | Nutrition per 100 g for an ingredient | In-memory cache only | USDA FoodData Central (external API) | Nic |
| AI agent service | 4004 | Generates recipe drafts with Groq tool calling | None | Groq, recipe service, nutrition service | Nic |

### Diagrams

Made with Mermaid. The source is in `docs/diagrams/*.mmd` 

**Microservices architecture**

![Microservices architecture](docs/diagrams/architecture.png)

**AI agent sequence** (`POST /api/assistant/recipe`)

![AI agent sequence diagram](docs/diagrams/ai-sequence.png)

## 3. Data

All data lives in one SQLite database owned by the **recipe service** (`backend/recipe-service/db/foodforge.db`).
No other service reads it: the AI agent and the gateway use the recipe service's API.
The nutrition service stores nothing permanently (it caches USDA answers in memory for one hour).

### Tables

Definitions: `backend/recipe-service/db/schema.sql`. Row counts are after `npm run seed`.

| Table | Key fields | Purpose | Rows |
|---|---|---|---|
| RECIPE | recipeID, name (unique, any capitalization), description, instructions, calories, protein, fat, carbs (per serving), servings, servingSizeGrams, cuisineID → CUISINE, source (`seed`/`user`/`ai`), createdAt | One row per recipe | 25 |
| INGREDIENT | ingredientID, name, categoryID → INGREDIENTCATEGORY, isStaple, imageURL | Every ingredient; staples (oil, salt, spices...) are never shown as options | 72 |
| INGREDIENTCATEGORY | categoryID, name | Groups ingredients on the selection page (Protein, Vegetables, ...) | 7 |
| CUISINE / DIET / FLAVORPROFILE | id, name, imageURL | Preference options | 11 / 3 / 6 |
| RECIPEINGREDIENT | recipeID → RECIPE, ingredientID → INGREDIENT, quantity, unit, lookup | Which ingredients a recipe uses, and how much (many-to-many) | 196 |
| RECIPEDIET / RECIPEFLAVOR | recipeID → RECIPE, dietID / flavorID | A recipe's diet labels and flavors (many-to-many) | 26 / 46 |
| DIETEXCLUSION | dietID → DIET, ingredientID → INGREDIENT | Ingredients each diet can't contain (e.g. Vegan: no Chicken, Eggs...) | 30 |

**Relationships.** A recipe belongs to one cuisine and links to many ingredients, diets and flavors through the
three link tables. Deleting a recipe deletes its links (`ON DELETE CASCADE`). An ingredient, diet or flavor that a
recipe still uses can't be deleted.

**Keeping the data consistent.**
- Every create and edit is checked by `db/rules.js` first: names must be real options, every ingredient needs an
  amount in g or ml, and at most 20 ingredients.
- Each recipe and its links are written in **one transaction**, so a failure never leaves a half-saved recipe.
- Nutrition and diet labels are calculated by the server, not taken from the user or the AI.
- Recipe names are unique (`409` on a duplicate). The 25 starter recipes (`source = seed`) can't be edited or deleted (`403`).
- All queries are parameterized (`?`), and all database code lives in `backend/recipe-service/db/`.

### Sample records

`GET /api/recipes/1` (a starter recipe, shortened):
```json
{
  "recipeID": 1, "name": "Chicken Fried Rice", "source": "seed", "cuisine": "Chinese",
  "description": "Quick weeknight fried rice with chicken, egg, and vegetables.",
  "calories": 520, "protein": 38, "fat": 14, "carbs": 60, "servings": 1, "servingSizeGrams": 600,
  "ingredients": [
    { "name": "Chicken", "quantity": 150, "unit": "g", "lookup": null },
    { "name": "Eggs", "quantity": 2, "unit": "whole", "lookup": null },
    { "name": "Rice", "quantity": 1, "unit": "cup cooked", "lookup": null }
  ],
  "diets": [], "flavors": ["Savory", "Umami"]
}
```

`GET /api/recipes/2` (a starter recipe, shortened):
```json
{
  "recipeID": 2, "name": "Beef and Broccoli", "source": "seed", "cuisine": "Chinese",
  "calories": 540, "protein": 40, "fat": 18, "carbs": 55, "servings": 1, "servingSizeGrams": 550,
  "ingredients": [
    { "name": "Beef", "quantity": 150, "unit": "g", "lookup": null },
    { "name": "Broccoli", "quantity": 2, "unit": "cups", "lookup": null },
    { "name": "Garlic", "quantity": 2, "unit": "cloves", "lookup": null }
  ],
  "diets": [], "flavors": ["Savory", "Umami"]
}
```

A recipe created in the app (`POST /api/recipes`). Nutrition per serving was calculated by the server from USDA data:
```json
{
  "recipeID": 26, "name": "Garlic Chicken Rice Bowl", "source": "user", "cuisine": "Chinese",
  "calories": 583, "protein": 34, "fat": 15.6, "carbs": 78.6, "servings": 2, "servingSizeGrams": 255,
  "ingredients": [
    { "name": "Chicken", "quantity": 300, "unit": "g" },
    { "name": "Rice", "quantity": 200, "unit": "g" },
    { "name": "Garlic", "quantity": 10, "unit": "g" }
  ],
  "diets": ["Gluten-Free"], "flavors": ["Savory"]
}
```

### Why SQLite

SQLite needs no database server: it is built into Node (`node:sqlite`) and stores everything in one file, so graders
can run the project with no accounts or installs. It is still a real relational database: foreign keys, `CHECK`
rules, unique names and transactions keep recipes and their ingredient, diet and flavor links consistent, which
matters because our data is highly relational (many-to-many links). For production with many users, the same schema
could move to a hosted MySQL or PostgreSQL database.

### Seeding and database commands

- `npm run seed` (from the project root) creates the database if needed and loads 25 starter recipes plus every
  ingredient, cuisine, diet and flavor. It never deletes anything, including saved recipes.
- `npm run db:reset` deletes the database and rebuilds it. **This also deletes saved recipes.** Stop the services first.
- `npm run db:check` (in `backend/recipe-service`) audits the database: integrity, foreign keys, and diet labels.

## 4. API

The browser only calls the API Gateway. Every service route except `/health` and `/docs` needs the
`x-api-key` header, which only the gateway sends.

| Method | Path | Service | Purpose |
|---|---|---|---|
| GET | /api/health | Gateway | Each service up/down (503 if any is down) |
| GET | /api/options | Recipe | Selectable ingredients, macros and preferences |
| GET | /api/rules | Recipe | Pantry staples and diet rules |
| POST | /api/recipe/search | Recipe | Find stored recipes matching the selections |
| GET | /api/recipes | Recipe | List all recipes |
| GET | /api/recipes/:id | Recipe | One recipe |
| POST | /api/recipes | Recipe | Create a recipe (nutrition is calculated by the server) |
| PUT | /api/recipes/:id | Recipe | Edit a recipe |
| DELETE | /api/recipes/:id | Recipe | Delete a recipe (starter recipes are protected) |
| GET | /api/nutrition?ingredient= | Nutrition | Nutrition per 100 g from USDA |
| POST | /api/assistant/recipe | AI agent | Generate an unsaved AI recipe draft |

**Swagger UI** (with the services running):
[Gateway](http://localhost:3000/docs) ·
[Recipe service](http://localhost:4001/docs) ·
[Nutrition service](http://localhost:4003/docs) ·
[AI agent service](http://localhost:4004/docs)

**Service-to-service composition.** When a recipe is created or edited (`POST`/`PUT /api/recipes`), the recipe
service calls the nutrition service once per ingredient, which looks the ingredient up in USDA FoodData Central.
The recipe service then calculates calories, protein, fat and carbs per serving from the gram amounts and saves them.
The AI agent's tools also call the recipe and nutrition services (see AI Agent).

**`npm run lint:api`:**
```
validating backend\api-gateway\openapi.yaml...
backend\api-gateway\openapi.yaml: validated in 24ms
validating backend\recipe-service\openapi.yaml...
backend\recipe-service\openapi.yaml: validated in 17ms
validating backend\nutrition-service\openapi.yaml...
backend\nutrition-service\openapi.yaml: validated in 6ms
validating backend\ai-agent-service\openapi.yaml...
backend\ai-agent-service\openapi.yaml: validated in 9ms
Woohoo! Your API descriptions are valid. 🎉
```

## 5. AI Agent

**User task.** "Create a recipe from the ingredients I have that fits my diet and nutrition goals."

**Tools** (each calls another service through its API with `x-api-key`):

| Tool | Purpose | Arguments | Calls |
|---|---|---|---|
| searchRecipes | Find existing recipes that use the ingredients | `ingredients` (names from the allowed list) | Recipe service `POST /recipe/search` |
| getIngredientNutrition | Real nutrition per 100 g, to plan quantities | `ingredients`: food names, e.g. `["chicken breast", "white rice"]` | Nutrition service `GET /nutrition` |

**Output schema.** `AssistantResult` in `backend/ai-agent-service/openapi.yaml` (also in the gateway's spec):
the recipe draft (name, cuisine, diets, flavors, servings, ingredients in g/ml, instructions, nutrition per serving)
plus `toolsUsed`, `nutritionSources`, `targetsMet`, `targetMisses`, `saved: false` and `aiGenerated: true`.
The draft is validated with zod and checked against the recipe rules before it is returned.

**Sample `toolsUsed` trace** (live run with Groq, Chicken + Rice + Garlic, result "Garlic Chicken with Rice"):
```json
"toolsUsed": [
  { "tool": "searchRecipes", "args": { "ingredients": ["Chicken", "Rice", "Garlic"] } },
  { "tool": "getIngredientNutrition", "args": { "ingredients": ["chicken breast", "white rice", "garlic", "olive oil"] } }
]
```

**Guardrails.**
- At most 5 rounds with Groq; 10 s per Groq call, 75 s per run, 90 s at the gateway
- Input limits (at most 51 ingredients, short strings) and every selection must be a real option
- Diets are checked before any AI call; the AI may only use the user's ingredients and pantry staples
- Friendly 429 (rate-limited) and 503 (unavailable) errors; leaving the page cancels the run
- The rest of the app keeps working when the AI service is down (the gateway answers 502)
- Drafts are never saved automatically: the user reviews and saves them

**Mock mode.** `AI_MODE=mock` (the default) replaces Groq with a scripted stand-in, so the project runs without a
Groq key. It still calls the real recipe and nutrition services and returns a schema-valid draft marked `mock: true`.
`AI_MODE=live` with `GROQ_API_KEY` uses Groq.

**Known limitations and ethics.**
- **Accuracy and overreliance.** Nutrition is an estimate: USDA's best match is not always the exact food
  (e.g. "rice" may match a specific variety), and amounts are planned by the AI. The app shows which USDA food each
  value came from, but users should not rely on it for medical diets.
- **Allergies.** Diets are enforced, but allergies are not checked. Users must read the ingredient list.
- **Bias.** The model may favor familiar Western dishes. Users can pick a cuisine, and cuisine and flavor labels
  must be real options from our database.
- **Privacy.** No accounts or personal data are collected. Only the selected ingredients and preferences are sent to
  Groq, and the Groq key stays on the server.
- **Human in the loop.** AI drafts are clearly labeled and never saved automatically. The user reviews, edits and
  chooses to save.

## 6. Setup and Run

**Prerequisites:** Node.js 24 or newer and npm. No database server is needed (SQLite is built into Node).

1. **Install everything** (from the project root):
   ```
   npm run install-all
   ```
2. **Create the `.env` files.** Each backend service has a `.env.example`; copy it to `.env` in the same folder:
   ```
   cp backend/api-gateway/.env.example backend/api-gateway/.env
   cp backend/recipe-service/.env.example backend/recipe-service/.env
   cp backend/nutrition-service/.env.example backend/nutrition-service/.env
   cp backend/ai-agent-service/.env.example backend/ai-agent-service/.env
   ```
   The defaults work as they are: `AI_MODE=mock` needs no Groq key, and `USDA_API_KEY=DEMO_KEY` works for light use.
   `DEMO_KEY` allows only about 30 lookups an hour, so AI drafts soon show "Partial nutrition"; for a full demo, get a
   free key (emailed right away) at https://fdc.nal.usda.gov/api-key-signup and put it in
   `backend/nutrition-service/.env`.
   For the live AI, set `AI_MODE=live` and `GROQ_API_KEY` in `backend/ai-agent-service/.env`.
3. **Seed the database** (once, before the first start):
   ```
   npm run seed
   ```
4. **Start everything** (gateway, three services and React, in one terminal):
   ```
   npm start
   ```

| What | URL |
|---|---|
| App | http://localhost:5173 |
| API Gateway | http://localhost:3000 (health: http://localhost:3000/api/health) |
| Recipe / Nutrition / AI services | ports 4001 / 4003 / 4004 |

**How to test the main features**
1. On the Home page, pick at least two ingredients and click **Next: Macros**. Set optional macro goals, click
   **Next: Food Preferences**, pick optional cuisines, diets and flavors, and click **Next: Find Recipes**.
2. The Recipes page shows matching recipes; use the arrows to browse them. After the last one, click
   **Generate AI Recipe**, open **How this recipe was produced** to see the tools the agent used, then click
   **Review and Save**.
3. On the **Review Recipe Draft** page, edit a field (for example servings) and click **Save Recipe** (Create).
   Click **View Saved Recipe** to open it (Read), then **Edit Recipe** and **Save Changes** (Update), and finally
   **Delete Recipe** and confirm (Delete). The **Recipes** link in the header opens the Recipe Library with all
   saved recipes; starter recipes are read-only.
4. Stop one service (e.g. the AI service) and check that the rest of the app still works and `/api/health` shows it down.

## 7. Testing

Run through the gateway (`http://localhost:3000`) with all services started by `npm start` and `AI_MODE=mock`,
except where noted. Test recipe body (used in 1 and 3):
`{"name":"Garlic Chicken Rice Bowl","description":"Simple test bowl.","instructions":"1. Cook rice. 2. Pan-fry chicken with garlic. 3. Serve.","cuisine":"Chinese","servings":2,"ingredients":[{"name":"Chicken","quantity":300,"unit":"g"},{"name":"Rice","quantity":200,"unit":"g"},{"name":"Garlic","quantity":10,"unit":"g"}],"diets":[],"flavors":["Savory"]}`

| # | Request | Expected | Actual | Pass/Fail |
|---|---|---|---|---|
| 1 | `POST /api/recipes` with the test recipe | 201, recipe with a new `recipeID`, `source: "user"` and nutrition per serving calculated by the server | 201, `recipeID: 26`, 583 kcal / 34 g protein per serving, `diets: ["Gluten-Free"]`, `nutritionComplete: true` | Pass |
| 2 | `GET /api/recipes/26` | 200, the saved recipe | 200, "Garlic Chicken Rice Bowl", 583 kcal, servings 2 | Pass |
| 3 | `PUT /api/recipes/26` with `"servings": 3` | 200, nutrition per serving recalculated | 200, servings 3, 388 kcal per serving | Pass |
| 4 | `DELETE /api/recipes/26`, then `GET /api/recipes/26` | 204 with an empty body, then 404 | 204, then 404 `{"error":"Recipe '26' was not found."}` | Pass |
| 5 | `POST /api/recipes` with `{"description":"no name"}` | 400 with a list of problems | 400 `{"error":"The recipe is not valid.","details":["name: must be 1-100 characters.","instructions: ...","ingredients: must be a non-empty array.","cuisine: must be one of ..."]}` | Pass |
| 6 | `GET http://localhost:4001/recipes` directly, no `x-api-key` | 401 | 401 `{"error":"Missing or invalid API key."}` | Pass |
| 7 | `GET /api/recipes/99999` | 404 | 404 `{"error":"Recipe '99999' was not found."}` | Pass |
| 8 | Stop the nutrition service, then `GET /api/nutrition?ingredient=rice` | 502 from the gateway | 502 `{"error":"The API Gateway could not reach the nutrition service."}` | Pass |
| 9 | `POST /api/assistant/recipe` with `{"ingredients":["Chicken","Rice","Garlic"],"macros":{},"foodPref":{"Cuisine":["Chinese"],"Diet":[],"Flavor Profile":[]}}` (mock mode) | 200, a recipe draft with `toolsUsed`, `aiGenerated: true`, `saved: false` | 200, "Chicken, Rice & Garlic Skillet", `toolsUsed`: searchRecipes, getIngredientNutrition; `aiGenerated: true`, `saved: false`, `mock: true` | Pass |
| 10 | `DELETE /api/recipes/1` (a starter recipe) | 403 | 403 `{"error":"Recipe '1' is a starter recipe and can't be deleted."}` | Pass |
| 11 | `GET /api/health` with everything running | 200, every service up | 200 `{"status":"ok","services":{"recipe":"up","nutrition":"up","ai":"up"}}` | Pass |
| 12 | `GET /api/health` with the nutrition service stopped; then `GET /api/recipes` | 503 with nutrition down; the rest of the app keeps working | 503 `{"status":"degraded",...,"nutrition":"down"}`; `GET /api/recipes` still 200 | Pass |

**Automated tests (AI agent service):** `npm test` in `backend/ai-agent-service` runs 26 tests with fake services
(no Groq key, network or database needed). Result: 26 passed, 0 failed.

**Fresh-clone check (Dec 9):** Abby cloned `master` into a new folder and followed only section 6
(`npm run install-all`, copy the `.env` files, `npm run seed`, `npm start`). All five parts started and the app worked
in mock mode. Two things we hit: `DEMO_KEY` ran out of lookups during testing, so AI drafts showed "Partial nutrition"
until we used a free USDA key (see section 6); and nutrition said "temporarily unavailable" when a router could not
resolve `api.nal.usda.gov` (switching the computer's DNS fixed it).

Henry independently repeated the fresh-clone test on December 9 using the README and AI_MODE=mock. 
Service health, recipe generation, both tool traces, draft review, saving, viewing, editing, and deletion all passed.

## 8. Team

### Contributions and service ownership

| Member | Owned | Contributions |
|---|---|---|
| Abby | Recipe service data, CRUD and nutrition | Database design: the ERD and relational schema, and `db/schema.sql` built from them (tables, keys, and constraints such as case-insensitive names and non-negative macros/calories); database setup, seed and reset scripts with the 25 starter recipes; recipe data cleanup and moving the data into the backend; AI recipe rules (ingredient/staple enforcement, diet labels, cuisine/flavor/servings checks); recipe CRUD routes (list, view, create, edit, delete) with validation and consistent errors (400/403/404/409/503); transactional create/update in `db/save.js`; server-side nutrition per serving from the nutrition service (service-to-service call); database migration for user recipes; OpenAPI specs and Swagger UI for the nutrition and AI agent services; `lint:api` for all four specs; README, diagrams and test results; fresh-clone check of the setup steps |
| Henry | React frontend and frontend integration; project leadership and Scrum facilitation | React refactor and responsive UI; ingredient, macro and food-preference selection; stored and AI recipe results; editable draft review and Recipe Library CRUD screens; shared API client, loading/error/empty states, retry and duplicate-click handling; manual CRUD and service-recovery testing; WebP image optimization; JSON error handling in the AI and nutrition services; gateway and recipe-service OpenAPI/Swagger setup, followed by request/response examples and error documentation across all four APIs; branch integration, project coordination and design documents |
| Nic | Gateway, nutrition service, AI agent | API gateway: one public entry point that adds the internal key, forwards the recipe CRUD, search and assistant routes, and returns 502/503/504 when a service is down or slow; nutrition service: USDA FoodData Central lookups for nutrition value of each ingredient with an in-memory cache; AI agent: Groq tool-calling loop (`searchRecipes`, `getIngredientNutrition`) with zod validation, rule checks, and up to 3 correction attempts; guardrails: step and time limits, rate-limit handling, and cancellation when the user leaves the page (frontend to gateway to agent); mock mode (`AI_MODE=mock`) so the project runs without a Groq key; removed automatic saving so drafts are returned for the user to review, and kept saved nutrition matching the draft (`lookup` field); 26 automated tests for the AI service (`npm test`) |

### AI Assistance

**Abby**
- **Tool:** Claude Code (Anthropic).
- **Helped with:** planning the CRUD work, scaffolding code and specs for me to complete, explaining errors, reviewing my
  code, running tests, and drafting README sections.
- **Significant AI-suggested code:** turning my ERD and relational schema into the SQL in `db/schema.sql`, the
  transaction helpers in `db/save.js`, the database migration in `db/database.js`, and the `nutrition.js` structure.
  I read and tested each one, and fixed problems we found (for example the migration dropping indexes).
- **Implemented and tested myself:** the database design (the ERD and relational schema, including the keys and
  constraints such as case-insensitive names and non-negative macros/calories), the CRUD route handlers in `recipe-service/server.js`, `deleteRecipe` and
  `listRecipes`, the nutrition calculation loop, and parts of the nutrition and AI agent OpenAPI specs and Swagger
  setup. I tested every status code with curl and Swagger.

**Henry**
- **Tool:** OpenAI Codex (ChatGPT).
- **Helped with:** learning React and Express patterns, planning the frontend refactor, explaining syntax and errors,
  providing requested code examples, preparing image assets and WebP conversions, reviewing changes and merges,
  and checking the assignment rubric.
- **Significant AI-assisted work:** shared API/error-handling patterns, recipe-generation state and form examples,
  OpenAPI specification templates, and the final batch of reusable error responses and request/success examples.
- **Implemented and tested myself:** assembled and adapted the React components, routing, styling, selection state,
  frontend-to-gateway requests, and recipe review/save/edit/delete workflows. I reviewed and adapted AI suggestions,
  tested the UI and CRUD flows, and checked loading, duplicate-click prevention, validation errors and recovery with
  services stopped and restarted. I also handled project coordination, Scrum facilitation and the design documents.

**Nic**
- **Tool:** Claude Code (Anthropic).
- **Helped with:** setting up the API gateway, guiding me step by step through the AI agent integration (tool calling,
  validation, time limits), reducing token usage, writing the automated tests, merging teammates' branches, and
  commits and pull requests.
- **Significant AI-suggested code:**  mock mode in `mockGroq.js`,
  cancellation and time limits in `timing.js`, and the automated tests in `test/`. Before each change I had it explain
  the code, then I reviewed the diffs and ran the tests and the app before committing.
- **Implemented and tested myself:** the `try-tool.js`, `try-groq.js` and `try-agent.js` scripts, which test the AI
  pieces one step at a time (one tool, one Groq round, then the full agent) against the real services; manual testing
  of the full app in the browser in mock and live mode.

### Final Sprint Review (Sprint 3)

TCSS 460 - Project Phase III - Sprint 3 Status Report

- **Group name:** Hungry, Hungry Hippos · **Group number:** 01
- **Team leader (this sprint):** Nic Ferencko · **Scrum master:** Abby Hinds
- **Team status:** On Track
- **Sprint goal:** Finish the rest of the project specifications: full CRUD for saved recipes, an editable review
  step for AI drafts, API documentation, and testing.
- **Service status:** All five parts run with `npm start`.

  | Service | Port | Owner | Status |
  |---|---|---|---|
  | API Gateway | 3000 | Nic | Working; `/api/health` reports each service and the app keeps working when one is down; OpenAPI complete |
  | Recipe service | 4001 | Abby | Working; full CRUD with server-side validation and nutrition; OpenAPI complete |
  | Nutrition service | 4003 | Nic | Working; depends on the external USDA API; OpenAPI complete |
  | AI agent service | 4004 | Nic | Working live generation and mock mode (`AI_MODE=mock`, no Groq key needed); OpenAPI complete |
  | Frontend | 5173 | Henry | Working; draft review page and Recipe Library CRUD screens complete |
- **Summary of progress:** Added Recipe Library CRUD (`GET`, `POST`, `PUT`, `DELETE /api/recipes`) with server-side
  validation and nutrition calculated by the recipe service. AI drafts are no longer saved automatically; the user
  reviews and edits them first. Added cancellation, time limits and rate-limit handling to the AI agent, 26
  automated tests, OpenAPI specs for all four APIs, consistent JSON errors, diagrams and this README.
- **Backlog status:** All Core features are done. Saved favorites are partially done (no download). Custom
  ingredient entry, substitutions and automatic scaling were moved to future work.
- **Who did what:** Abby: recipe CRUD routes, validation, server-side nutrition, database migration, nutrition and
  AI OpenAPI specs, diagrams and README. Henry: draft review page, Recipe Library screens, frontend error states,
  gateway and recipe-service OpenAPI specs, merging and CRUD testing. Nic: gateway routes for saved recipes, AI
  cancellation and time limits, mock mode, save-flow fixes and automated tests (details in the table above).
- **Risks and challenges:** Groq's free-tier rate limits; noisy USDA search results; changing the database schema
  after teammates already had data; keeping three branches in sync during heavy parallel work.
- **Retrospective:** what went well: clear service ownership let us work in parallel, and mock mode and the
  test table made it easy to check each other's work · what did not: a lot of work landed in the last few
  days, so we had to cram · what we would change: merge smaller pull requests more often and agree on API
  contracts (OpenAPI) before writing the code.

### Challenges and future work

**Challenges**
- Groq's free tier allows only a few requests per minute, and one agent run makes several, so we built mock mode,
  rate-limit handling and cancellation.
- USDA search results are noisy ("rice" first matched rice crackers), so the nutrition service scores candidates to
  pick the plainest food. It is still not perfect.
- Changing the database after teammates already had data: new columns and a new `source` value are added by
  migrations instead of a reset.
- Keeping three branches in sync during heavy parallel work.

**Future work**
- Custom ingredient entry, ingredient substitutions and automatic recipe scaling (deferred features)
- User accounts so each user has their own Library
- Allergy checks
- Deployment, and Docker Compose for one-command setup
