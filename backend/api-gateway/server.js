require("dotenv").config();
const express = require("express");
const cors = require("cors");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yaml");
const fs = require("node:fs");
const path = require("node:path");

const spec = YAML.parse(fs.readFileSync(path.join(__dirname, "openapi.yaml"), "utf-8"));
const app = express();
const PORT = process.env.PORT || 3000;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY;

//service URLs come from the environment, with localhost defaults
const SERVICES = {
    recipe: process.env.RECIPE_SERVICE_URL || "http://localhost:4001",
    nutrition: process.env.NUTRITION_SERVICE_URL || "http://localhost:4003",
    ai: process.env.AI_SERVICE_URL || "http://localhost:4004",
};


app.use(cors({ origin: process.env.FRONTEND_ORIGIN || "http://localhost:5173" }));
app.use(express.json());
app.use("/docs", swaggerUi.serve, swaggerUi.setup(spec));

//forwards a request to a service, adds the internal x-api-key, and passes the
//service's status and body straight back (including an empty 204)
//if the service cannot be reached: 502
//timeoutMs: how long to wait for the service (default: 90 s for the AI service, 10 s for the others)
async function forward(res, serviceName, path, { method = "GET", body, query, timeoutMs } = {}) {
    const url = new URL(path, SERVICES[serviceName]);
    if (query) url.search = new URLSearchParams(query).toString();

    //CANCELLATION: if the browser hangs up, stop waiting and hang up on the service too
    //(the AI service sees that and stops its run). "close" also fires after a normal reply, hence the check
    const clientGone = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) clientGone.abort();
    });
    const timeout = AbortSignal.timeout(timeoutMs ?? (serviceName === "ai" ? 90000 : 10000));

    try {
        const response = await fetch(url, {
            method,
            headers: {
                "x-api-key": SERVICE_API_KEY,
                ...(body !== undefined && { "Content-Type": "application/json" }),
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            //the AI service makes several Groq calls, so it gets longer
            signal: AbortSignal.any([timeout, clientGone.signal]),
        });

        //read as text first: a 204 has no body, so calling .json() on it would throw
        const text = await response.text();
        res.status(response.status);
        if (!text) return res.end();
        res.type(response.headers.get("content-type") || "application/json").send(text);
    } catch (err) {
        //the browser left: there is no one to answer
        if (clientGone.signal.aborted) {
            console.log(`Client hung up; cancelled the ${serviceName} request`);
            return;
        }
        //AbortSignal.timeout fires a "TimeoutError": the service is up but too slow
        if (err.name === "TimeoutError") {
            console.error(`Gateway timed out waiting for ${serviceName} service`);
            return res.status(504).json({ error: `The ${serviceName} service took too long to respond. Please try again.` });
        }
        console.error(`Gateway could not reach ${serviceName} service:`, err.message);
        res.status(502).json({ error: `The API Gateway could not reach the ${serviceName} service.` });
    }
}

//HEALTH: reports every service as up or down (503 if any is down)
app.get("/api/health", async function (req, res) {
    const entries = await Promise.all(
        Object.entries(SERVICES).map(async ([name, baseUrl]) => {
            try {
                const response = await fetch(new URL("/health", baseUrl), { signal: AbortSignal.timeout(3000) });
                return [name, response.ok ? "up" : "down"];
            } catch {
                return [name, "down"];
            }
        })
    );
    const services = Object.fromEntries(entries);
    const allUp = entries.every(([, status]) => status === "up");
    res.status(allUp ? 200 : 503).json({ status: allUp ? "ok" : "degraded", gateway: "up", services });
});

//OPTIONS: everything the frontend can show as a selection (from the recipe service's database)
app.get("/api/options", (req, res) =>
    forward(res, "recipe", "/options"));

//Recipe review uses the same pantry-staple rules as the recipe service.
app.get("/api/rules", (req, res) =>
    forward(res, "recipe", "/rules"));

//RECIPES
app.post("/api/recipe/search", (req, res) =>
    forward(res, "recipe", "/recipe/search", { method: "POST", body: req.body }));

//SAVED RECIPES (the recipe service's database): list, view, create and delete
//the id is encoded so it can only ever be one path segment (no "../" tricks)
app.get("/api/recipes", (req, res) =>
    forward(res, "recipe", "/recipes"));

app.get("/api/recipes/:id", (req, res) =>
    forward(res, "recipe", `/recipes/${encodeURIComponent(req.params.id)}`));

//creating a recipe makes the recipe service look up nutrition (up to 10 s per lookup),
//so wait longer than that: otherwise we could answer 504 for a recipe that was then saved
app.post("/api/recipes", (req, res) =>
    forward(res, "recipe", "/recipes", { method: "POST", body: req.body, timeoutMs: 20000 }));

//forwards the edited recipe to the recipe service
app.put("/api/recipes/:id", (req, res) =>
    forward(res, "recipe", `/recipes/${encodeURIComponent(req.params.id)}`, {
        method: "PUT",
        body: req.body,
        timeoutMs: 20000,
    }));

//starter (seed) recipes can't be deleted; the recipe service answers 403 for those
app.delete("/api/recipes/:id", (req, res) =>
    forward(res, "recipe", `/recipes/${encodeURIComponent(req.params.id)}`, { method: "DELETE" }));

//NUTRITION
app.get("/api/nutrition", (req, res) =>
    forward(res, "nutrition", "/nutrition", { query: req.query }));

//AI ASSISTANT: generates a new recipe from the user's selections (same body as /api/recipe/search)
app.post("/api/assistant/recipe", (req, res) =>
    forward(res, "ai", "/assistant/recipe", { method: "POST", body: req.body }));

//default route: must stay below every route above
app.use(function (req, res) {
    res.status(404).json({ error: "Endpoint not found." });
});

//errors are always { error } JSON, never Express's HTML page (which shows a stack trace and file paths)
app.use(function (err, req, res, next) {
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ error: "The request body is not valid JSON." });
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong in the API gateway." });
});

app.listen(PORT, function () {
    console.log("api-gateway running at http://localhost:" + PORT);
});
