require("dotenv").config();
const express = require("express");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yaml");
const fs = require("node:fs");
const path = require("node:path");

const app = express();
const spec = YAML.parse(fs.readFileSync(path.join(__dirname, "openapi.yaml"), "utf-8"));
const PORT = process.env.PORT || 4003;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY;

//USDA FoodData Central: free, needs an API key from https://fdc.nal.usda.gov/api-key-signup
//Without one we fall back to USDA's shared DEMO_KEY, which is heavily rate-limited (fine for a quick test only).
const USDA_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const USDA_API_KEY = process.env.USDA_API_KEY || "DEMO_KEY";
if (!process.env.USDA_API_KEY) {
    console.warn("USDA_API_KEY is not set; using DEMO_KEY (very low rate limit).");
}

//USDA nutrient ids
const NUTRIENT = {
    kcal: 1008,           //Energy (kcal)
    kcalAtwaterSpecific: 2048,
    kcalAtwaterGeneral: 2047,
    kj: 1062,             //Energy (kJ)
    protein: 1003,
    fat: 1004,
    carbs: 1005,          //Carbohydrate, by difference
};

//Answers are cached in memory: an AI run often asks about the same ingredient several times,
//and this keeps us well under USDA's hourly rate limit.
const cache = new Map();
const CACHE_MS = 60 * 60 * 1000;

//one retry if USDA has a server error
async function fetchFromUsda(url) {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
        response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (response.status < 500) break;
        await new Promise((resolve) => setTimeout(resolve, 700));
    }
    return response;
}

function nutrientValue(food, id) {
    const n = food.foodNutrients?.find((x) => x.nutrientId === id);
    return typeof n?.value === "number" ? n.value : null;
}

//Foundation foods often report energy only as an "Atwater" value, so try each in turn
function caloriesOf(food) {
    const kcal = nutrientValue(food, NUTRIENT.kcal)
        ?? nutrientValue(food, NUTRIENT.kcalAtwaterSpecific)
        ?? nutrientValue(food, NUTRIENT.kcalAtwaterGeneral);
    if (kcal !== null) return kcal;
    const kj = nutrientValue(food, NUTRIENT.kj);
    return kj === null ? null : kj / 4.184;
}

//Words that mean "a processed product", not the plain ingredient a recipe would use.
const PROCESSED = /\b(snacks?|crackers?|cakes?|cookies?|breaded|lunchmeat|luncheon|roll|fast foods?|babyfood|infant|sauce|condensed|cubes|bouillon|sweetened|beverages|candies|cereals?|frozen|canned|restaurant|nuggets?|patties|sandwich|pie|chips|mix|smoked|dried|dehydrated|powder|cured|pickled|additives|alaska native|yolk|flour|pre-gelatinized|puffed|sliced|oven-roasted|caramel|rind|buttermilk|belly|sheep|goat|microwave)\b/g;
//Words that mean "the ordinary whole ingredient"
const PLAIN = /\b(whole|raw|fresh|meat only|ready-to-serve)\b/g;
//words people use that USDA spells differently
const SYNONYMS = { bbq: "barbecue", hamburger: "ground beef", popcorn: "popcorn air-popped" };

//USDA's own ranking often puts products first ("rice" -> "Rice crackers"),
//so we score the candidates and pick the plainest food that matches the search.
function scoreFood(food, query) {
    const desc = food.description.toLowerCase();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    let score = 0;

    //every search word should appear (allow plurals, e.g. "egg" in "eggs")
    for (const w of words) {
        const stem = w.replace(/e?s$/, "");
        if (desc.includes(stem)) score += 10;
        else score -= 20;
    }
    //"Rice, white..." beats "Snacks, rice cakes"; "Sauce, barbecue" counts for "barbecue sauce"
    if (words.some((w) => desc.startsWith(w.replace(/e?s$/, "")))) score += 15;
    if (words.length > 1 && desc.includes(query.toLowerCase())) score += 10;   //exact phrase, e.g. "chicken broth"
    //processed-food words count against a food, unless the user searched for that word (e.g. "flour")
    const processed = (desc.match(PROCESSED) ?? []).filter((p) => !query.toLowerCase().includes(p));
    if (processed.length > 0) score -= 25;
    if (/\band\b/.test(desc)) score -= 8;                             //blends, e.g. "Oil, corn, peanut, and olive"
    score += 5 * (desc.match(PLAIN) ?? []).length;                   //plain, unprepared ingredient
    if (food.dataType === "Foundation") score += 2;                   //USDA's most carefully measured data
    score -= desc.length / 20;                                       //shorter = more generic
    return score;
}

app.use(express.json());
app.use("/docs", swaggerUi.serve, swaggerUi.setup(spec));

app.get("/health", function (req, res) {
    res.json({ status: "ok", service: "nutrition-service" });
});

//INTERNAL API KEY: everything below requires x-api-key
app.use(function (req, res, next) {
    if (!SERVICE_API_KEY || req.get("x-api-key") !== SERVICE_API_KEY) {
        return res.status(401).json({ error: "Missing or invalid API key." });
    }
    next();
});

//GET /nutrition?ingredient=chicken
//returns calories, protein, fat and carbs per 100 g for the best matching USDA food
app.get("/nutrition", async function (req, res) {
    const ingredient = req.query.ingredient;

    //validation
    if (typeof ingredient !== "string" || ingredient.trim().length === 0) {
        return res.status(400).json({ error: "Query parameter 'ingredient' is required." });
    }
    if (ingredient.length > 100) {
        return res.status(400).json({ error: "Query parameter 'ingredient' must be 100 characters or fewer." });
    }

    const query = ingredient.trim().split(/\s+/)
        .map((w) => SYNONYMS[w.toLowerCase()] ?? w).join(" ");   //"BBQ sauce" -> "barbecue sauce"
    const key = query.toLowerCase();
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) {
        return res.json(cached.body);
    }

    //Foundation + SR Legacy = generic foods measured by USDA (not branded products).
    //Their nutrient values are per 100 g.
    const url = new URL(USDA_URL);
    url.search = new URLSearchParams({
        api_key: USDA_API_KEY,
        query,
        dataType: "Foundation,SR Legacy",
        pageSize: "50",
    }).toString();

    let data;
    try {
        const response = await fetchFromUsda(url);
        if (response.status === 429) {
            return res.status(429).json({ error: "The nutrition data source is rate-limiting requests. Please try again shortly." });
        }
        if (response.status === 403) {
            throw new Error("USDA rejected the API key (403). Check USDA_API_KEY in nutrition-service/.env.");
        }
        if (!response.ok) throw new Error(`USDA FoodData Central returned ${response.status}`);
        data = await response.json();
    } catch (err) {
        console.error(err.message);
        return res.status(503).json({ error: "The nutrition data source is temporarily unavailable." });
    }

    //keep foods with believable calorie data (nothing is over 900 kcal/100 g; pure fat is ~900), then pick the best match
    const candidates = (data.foods ?? []).filter((food) => {
        const kcal = caloriesOf(food);
        return kcal !== null && kcal >= 0 && kcal <= 900;
    });
    if (candidates.length === 0) {
        return res.status(404).json({ error: `No nutrition data was found for '${query}'.` });
    }
    const food = candidates
        .map((f) => ({ f, score: scoreFood(f, query) }))
        .sort((a, b) => b.score - a.score)[0].f;

    const round = (value) => Math.max(0, Math.round((value ?? 0) * 10) / 10);
    const body = {
        ingredient: ingredient.trim(),
        source: "USDA FoodData Central",
        matchedFood: food.description,
        fdcId: food.fdcId,
        per: "100g",
        calories: Math.round(caloriesOf(food)),
        protein: round(nutrientValue(food, NUTRIENT.protein)),
        fat: round(nutrientValue(food, NUTRIENT.fat)),
        carbs: round(nutrientValue(food, NUTRIENT.carbs)),
    };
    cache.set(key, { at: Date.now(), body });
    res.json(body);
});

app.use(function (req, res) {
    res.status(404).json({ error: "Endpoint not found." });
});

//one consistent error shape everywhere
//some errors were Express's HTML page when testing, need it to be a standard {error} shape
app.use(function (err, req, res, next) {
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ error: "The request body is not valid JSON." });
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong in the nutrition service." });
});

app.listen(PORT, function () {
    console.log("nutrition-service running at http://localhost:" + PORT);
});
