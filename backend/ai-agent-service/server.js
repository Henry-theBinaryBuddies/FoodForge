require("dotenv").config();
const express = require("express");
const { askGroq } = require("./ai");
const { z } = require("zod");
const { runAgent } = require("./agent");
const { getAllowedValues } = require("./tools");
const { buildTargets } = require("./targets");

//GUARDRAIL: input limits, so nobody can send a huge prompt
const AssistantRequest = z.object({
    ingredients: z.array(z.string().max(50)).min(1).max(15),
    macros: z.record(z.string(), z.string().max(30).nullable()).default({}),
    foodPref: z.record(z.string(), z.array(z.string().max(30)).max(15)).default({}),
});

//turns the user's selections into the sentence the agent works from
function buildGoal({ ingredients, macros, foodPref }, macroRanges) {
    const lines = [`Create a recipe using these ingredients: ${ingredients.join(", ")}.`];
    for (const [name, choice] of Object.entries(macros)) {
        if (choice) lines.push(`${name} target per serving: ${choice} (${macroRanges[name][choice]})`);
    }
    for (const [name, choices] of Object.entries(foodPref)) {
        if (choices.length > 0) lines.push(`${name} preference: ${choices.join(", ")}`);
    }
    return lines.join("\n");
}

const app = express();
const PORT = process.env.PORT || 4004;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY;

app.use(express.json());

app.get("/health", function (req, res) {
    res.json({ status: "ok", service: "ai-agent-service", mode: process.env.AI_MODE || "mock" });
});

//INTERNAL API KEY: everything below requires x-api-key
app.use(function (req, res, next) {
    if (!SERVICE_API_KEY || req.get("x-api-key") !== SERVICE_API_KEY) {
        return res.status(401).json({ error: "Missing or invalid API key." });
    }
    next();
});

//first AI call: proves Groq works from this service
app.get("/test-ai", async function (req, res) {
    try {
        const reply = await askGroq("Suggest one simple dinner using eggs and spinach. Keep it to two sentences.");
        res.json({ reply });
    } catch (err) {
        console.error(err);
        res.status(err.status === 429 ? 429 : 503).json({ error: "The assistant is temporarily unavailable. Please try again later." });
    }
});

//POST /assistant/recipe  body: { ingredients, macros, foodPref } (same as /recipe/search)
app.post("/assistant/recipe", async function (req, res) {
    const parsed = AssistantRequest.safeParse(req.body);
    if (!parsed.success) {
        const problems = parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message);
        return res.status(400).json({ error: "Invalid request.", details: problems });
    }
    const selections = parsed.data;

    try {
        //every selection must be a real option from GET /options (keeps arbitrary text out of the prompt)
        const allowed = await getAllowedValues();
        const prefLists = { Cuisine: allowed.cuisines, Diet: allowed.diets, "Flavor Profile": allowed.flavors };

        const invalid = [
            ...selections.ingredients
                .filter((name) => !allowed.ingredients.includes(name)),
            ...Object.entries(selections.macros)
                .filter(([name, choice]) => choice && !allowed.macros[name]?.[choice])
                .map(([name, choice]) => `${name}: ${choice}`),
            ...Object.entries(selections.foodPref)
                .flatMap(([category, choices]) =>
                    choices.filter((c) => !prefLists[category]?.includes(c)).map((c) => `${category}: ${c}`)),
        ];
        if (invalid.length > 0) {
            return res.status(400).json({ error: `Unknown selections: ${invalid.join(", ")}` });
        }

        const targets = buildTargets(selections.macros, allowed.macros);
        const result = await runAgent(buildGoal(selections, allowed.macros), targets);
        res.json({ ...result, aiGenerated: true });
    } catch (err) {
        console.error(err);
        if (err.status === 429) {
            return res.status(429).json({ error: "The assistant is busy right now. Please try again in a minute." });
        }
        if (err.status === 504) {
            return res.status(504).json({ error: "The assistant took too long. Please try again." });
        }
        if (err.status === 502) {
            return res.status(502).json({ error: "The assistant could not produce a valid recipe. Please try again." });
        }
        res.status(503).json({ error: "The assistant is temporarily unavailable. Please try again later." });
    }
});

app.use(function (req, res) {
    res.status(404).json({ error: "Endpoint not found." });
});

app.listen(PORT, function () {
    console.log("ai-agent-service running at http://localhost:" + PORT);
});
