require("dotenv").config();
const express = require("express");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yaml");
const fs = require("node:fs");
const path = require("node:path");
const { askGroq } = require("./ai");
const { z } = require("zod");
const { runAgent } = require("./agent");
const { getAllowedValues } = require("./tools");
const { buildTargets } = require("./targets");
const { isMockMode } = require("./mockGroq");

//GUARDRAIL: input limits, so nobody can send a huge prompt
const AssistantRequest = z.object({
    ingredients: z.array(z.string().max(50)).min(1).max(15),
    macros: z.record(z.string(), z.string().max(30).nullable()).default({}),
    foodPref: z.record(z.string(), z.array(z.string().max(30)).max(15)).default({}),
});

//turns the user's selections into the sentence the agent works from
//usable: the user's ingredients that fit their diets; blocked: { Chicken: ["Vegan"] }
function buildGoal({ macros, foodPref }, macroRanges, { usable, blocked, staples, dietExclusions }) {
    const lines = [
        `Create a recipe using these ingredients: ${usable.join(", ")}.`,
        `Pantry staples you may also use: ${staples.join(", ")}.`,
        "Use no other ingredients.",
    ];
    if (Object.keys(blocked).length > 0) {
        lines.push(`Do not use ${Object.keys(blocked).join(", ")}: they break the user's diet.`);
    }
    for (const diet of foodPref.Diet ?? []) {
        lines.push(`${diet} means none of: ${dietExclusions[diet].join(", ")}.`);
    }
    for (const [name, choice] of Object.entries(macros)) {
        if (choice) lines.push(`${name} target per serving: ${choice} (${macroRanges[name][choice]})`);
    }
    for (const [name, choices] of Object.entries(foodPref)) {
        if (choices.length > 0) lines.push(`${name} preference: ${choices.join(", ")}`);
    }
    return lines.join("\n");
}

const app = express();
const spec = YAML.parse(fs.readFileSync(path.join(__dirname, "openapi.yaml"), "utf-8"));
const PORT = process.env.PORT || 4004;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY;

app.use(express.json());
app.use("/docs", swaggerUi.serve, swaggerUi.setup(spec));

app.get("/health", function (req, res) {
    res.json({ status: "ok", service: "ai-agent-service", mode: isMockMode() ? "mock" : "live" });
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
    if (isMockMode()) {
        return res.json({ reply: "Mock mode: try a spinach omelette. Whisk the eggs, wilt the spinach in a pan, then cook them together.", mock: true });
    }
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

    //CANCELLATION: if the caller hangs up (user left the page, gateway gave up), stop the agent run
    //"close" also fires after a normal response, so only cancel if we hadn't finished answering
    const cancel = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) cancel.abort();
    });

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

        //DIETARY VALIDATION, before any AI call: which selected ingredients fit the user's diets?
        //if too few do, no recipe can pass the rules, so say why instead of spending a 30 s AI run
        const diets = selections.foodPref.Diet ?? [];
        const usable = [];
        const blocked = {};
        for (const name of selections.ingredients) {
            const breaks = diets.filter((diet) => allowed.dietExclusions[diet].includes(name));
            if (breaks.length > 0) blocked[name] = breaks;
            else usable.push(name);
        }
        const needed = Math.min(allowed.minSelectedUsed, new Set(selections.ingredients).size);
        if (usable.length < needed) {
            const reasons = Object.entries(blocked).map(([name, breaks]) => `${name} is not ${breaks.join(" or ")}`);
            return res.status(422).json({
                error: `Not enough of your ingredients fit your diet (${reasons.join("; ")}). ` +
                    `Choose at least ${needed} ingredients that do, or change your diet preferences.`,
            });
        }

        const targets = buildTargets(selections.macros, allowed.macros);
        const goal = buildGoal(selections, allowed.macros, { usable, blocked, ...allowed });
        const result = await runAgent(goal, targets, {
            selections,
            ingredientNames: [...usable, ...allowed.staples],
        }, cancel.signal);

        //Generation returns a draft. Only the user's Save action inserts a recipe.
        res.json({
            ...result,
            saved: false,
            aiGenerated: true,
            ...(isMockMode() && { mock: true }),
        });
    } catch (err) {
        //nobody is listening any more, so there is no one to send an error to
        if (cancel.signal.aborted) {
            console.log("[agent] cancelled: the caller hung up");
            return;
        }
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

//one consistent error shape everywhere
//some errors were Express's HTML page when testing, need it to be a standard {error} shape
app.use(function (err, req, res, next) {
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ error: "The request body is not valid JSON." });
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong in the AI Agent service." });
});

//only listen when run directly (npm start); the tests import `app` and listen on their own port
if (require.main === module) {
    app.listen(PORT, function () {
        console.log("ai-agent-service running at http://localhost:" + PORT +
            (isMockMode() ? " (mock mode: no Groq calls; set AI_MODE=live to use Groq)" : " (live mode: Groq)"));
    });
}

module.exports = { app };
