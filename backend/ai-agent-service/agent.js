const Groq = require("groq-sdk");
const { computeNutrition } = require("./nutrition");
const { getToolSchemas, toolHandlers, getAllowedValues, validateRecipe } = require("./tools");
const { buildRecipeSchema } = require("./recipeSchema");
const { checkTargets } = require("./targets");
const { createTimer, createDeadline } = require("./timing");
const { setTimeout: sleep } = require("node:timers/promises");   //a wait that a signal can cut short
const { isMockMode, createMockGroq } = require("./mockGroq");

const MAX_STEPS = 5;   //guardrail: never more than 5 rounds with Groq
const AGENT_BUDGET_MS = Number(process.env.AGENT_BUDGET_MS) || 75000;   //whole run, under the gateway's 90 s
const GROQ_CALL_TIMEOUT_MS = 10000;   //one Groq call; normal calls take 0.6-1.8 s
const WRITE_RESERVE_MS = 20000;       //stop researching when less than this is left
const CORRECTION_RESERVE_MS = 10000;  //don't start a correction with less than this left
const MAX_RATE_LIMIT_WAIT_MS = 15000; //longest we'll wait when Groq says "try again in N s"; longer means the key is genuinely busy

//PHASE 1 instructions: how to research
const SYSTEM_PROMPT = `You are FoodForge's recipe assistant.
1. First use searchRecipes to check whether the database already has a recipe for the user's ingredients. If it does, recommend it.
2. If none matches, create a new recipe built around the user's ingredients. Use ONLY the user's ingredients and the pantry staples listed in the request: the user may not have anything else. Respect every diet the user requires.
3. Call getIngredientNutrition ONCE with every ingredient that adds calories, including staples like oil, to confirm each one has USDA data.
   Use common, specific food names: "white rice" not "rice", "chicken breast" not "chicken", "olive oil" not "oil".
4. If a lookup fails, try one simpler name once; otherwise leave that ingredient out.
5. If the user gives nutrition targets, choose quantities and servings so ONE serving fits them, using the nutrition data you looked up.
6. When your research is finished, reply with only the word DONE. Do not write the recipe yet.`;

//PHASE 2 instructions: the exact shape RecipeCard.jsx renders, using only the app's allowed values
//ingredientNames: the only names allowed (the user's ingredients + pantry staples)
function recipeFormat({ cuisines, diets, flavors }, ingredientNames) {
    return `Research is over: do not call any more tools. Use only the data you already have
(nutrition is calculated by our code from your quantities, so do not include calories or macros). Now write the final recipe as a JSON object with exactly these keys:
- "name": string, the recipe title
- "description": string, one sentence
- "cuisine": one of ${JSON.stringify(cuisines)}
- "diets": array, only values from ${JSON.stringify(diets)} (FoodForge checks these against the ingredients)
- "flavors": array, only values from ${JSON.stringify(flavors)}
- "servings": whole number
- "ingredients": array of objects { "name": string, "quantity": number, "unit": "g" or "ml", "lookup": string }.
  "quantity" is the weight in grams (or ml for liquids) of the raw or dry ingredient.
  "lookup" is the specific food name you used with getIngredientNutrition, e.g. "white rice".
  "name" MUST be one of these, spelled exactly as listed (no other ingredients allowed): ${JSON.stringify(ingredientNames)}
- "instructions": string, numbered steps like "1. ... 2. ..."
Return only the JSON object.`;
}

let groq;   //created on first use, so the server starts even without a key

//one Groq call (or mock call); if rate-limited with a short wait that fits our deadline, wait and retry once
async function callGroq(client, label, body, timed, deadline) {
    try {
        return await timed(label, () => client.chat.completions.create(body, { signal: deadline.signal }));
    } catch (err) {
        const waitMs = Number(err.headers?.get("retry-after")) * 1000;
        const canWait = err.status === 429 && waitMs > 0 && waitMs <= MAX_RATE_LIMIT_WAIT_MS
            && waitMs < deadline.remaining() - 15000;   //leave time for the retried call
        if (!canWait) throw err;
        await timed("rate-limit wait", () => sleep(waitMs, undefined, { signal: deadline.signal }));
        return await timed(`${label} retry`, () => client.chat.completions.create(body, { signal: deadline.signal }));
    }
}

//rules: { selections, ingredientNames }
// selections      - what the user picked ({ ingredients, foodPref }); every draft is checked against them
// ingredientNames - the only ingredient names the model may use (user's ingredients that fit their diets + staples)
// cancelSignal    - fires if the user hangs up; every Groq call, tool call and wait then stops
async function runAgent(goal, targets = [], rules, cancelSignal) {
    const timer = createTimer();
    const deadline = createDeadline(AGENT_BUDGET_MS, cancelSignal);
    const cancelled = () => Object.assign(new Error("The request was cancelled."), { status: 499 });
    try {
        const result = await runSteps(goal, targets, rules, timer.timed, deadline);
        if (cancelSignal?.aborted) throw cancelled();   //nobody is waiting for it: don't save it
        return { ...result, timing: timer.summary() };
    } catch (err) {
        //the user left: checked first, because a cancel also fires the deadline signal
        if (cancelSignal?.aborted) {
            throw err.status === 499 ? err : Object.assign(cancelled(), { cause: err });
        }
        //time ran out, either the whole run (75 s) or one Groq call (10 s)
        if (deadline.signal.aborted || err instanceof Groq.APIConnectionTimeoutError) {
            throw Object.assign(new Error("The agent ran out of time."), { status: 504, cause: err });
        }
        throw err;
    } finally {
        console.log(timer.line());   //logged whether the run worked or failed
    }
}

async function runSteps(goal, targets, rules, timed, deadline) {
    const messages = [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: goal },
    ];
    const toolsUsed = [];
    const allowed = await getAllowedValues();          //the app's ingredients, cuisines, diets, flavors

    //AI_MODE=live: real Groq. maxRetries 0: a call never runs past its timeout; callGroq handles short 429 waits itself
    //otherwise mock mode: scripted replies, no key needed (mockGroq.js)
    let client;
    let source = "groq";   //label in the timing log
    if (isMockMode()) {
        client = createMockGroq(rules, allowed);
        source = "mock";
    } else {
        groq ??= new Groq({ apiKey: process.env.GROQ_API_KEY, timeout: GROQ_CALL_TIMEOUT_MS, maxRetries: 0 });
        client = groq;
    }
    const tools = await getToolSchemas();               //tool definitions, with the exact ingredient names
    const RecipeSchema = buildRecipeSchema(allowed);    //the check the final recipe must pass

    for (let step = 1; step <= MAX_STEPS; step++) {
        if (deadline.remaining() < WRITE_RESERVE_MS) break;   //running low: write with what we have

        const completion = await callGroq(client, `${source} research ${step}`, {
            model: process.env.GROQ_MODEL,
            messages,
            tools,
            reasoning_effort: "low",   //gpt-oss thinks less: fewer tokens, faster replies
        }, timed, deadline);
        const choice = completion.choices[0];
        //keep the tool calls but drop the hidden reasoning: resending it made every later call bigger
        const { reasoning, ...message } = choice.message;
        messages.push(message);

        //no tool requested: research is done, go write the recipe
        if (choice.finish_reason !== "tool_calls") break;

        //run every tool it asked for and add each result to the conversation
        for (const call of choice.message.tool_calls) {
            const args = JSON.parse(call.function.arguments);
            const handler = toolHandlers[call.function.name];
            const result = handler
                ? await timed(call.function.name, () => handler(args, { signal: deadline.signal }))
                : { error: `Unknown tool '${call.function.name}'.` };

            toolsUsed.push({ tool: call.function.name, args });
            messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
    }

    //PHASE 2: write the recipe as JSON, check it, allow one correction
    messages.push({ role: "user", content: recipeFormat(allowed, rules.ingredientNames) });

    const MAX_ATTEMPTS = 3;
    let best = null;   //the latest valid recipe, in case later attempts fail

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (best && deadline.remaining() < CORRECTION_RESERVE_MS) return best;   //a good recipe now beats a better one too late

        let final;
        try {
            final = await callGroq(client, `${source} write ${attempt}`, {
                model: process.env.GROQ_MODEL,
                messages,
                response_format: { type: "json_object" },   //Groq guarantees the reply is valid JSON
                reasoning_effort: "low",
            }, timed, deadline);
        } catch (err) {
            //out of time or rate-limited, but we already have a valid recipe: return it
            if (best && (deadline.signal.aborted || err.status === 429)) return best;
            const code = err.error?.error?.code;
            //tool_use_failed: it tried to call a tool, but there are none now
            //json_validate_failed: it ran out of tokens before finishing the JSON
            if (code !== "tool_use_failed" && code !== "json_validate_failed") throw err;   //429, 503... go to the caller
            messages.push({ role: "user", content: "Write the JSON recipe now, briefly, with no tool calls." });
            continue;
        }
        const reply = final.choices[0].message.content;
        const check = RecipeSchema.safeParse(JSON.parse(reply));

        //RECIPE RULES (recipe service): only the user's ingredients + pantry staples, the user's diets
        //respected, real cuisine/flavors. A recipe that fails is never shown or saved.
        let ruleProblems = [];
        let recipe;
        if (check.success) {
            let verdict;
            try {
                verdict = await timed(`rules check ${attempt}`, () =>
                    validateRecipe(check.data, rules.selections, deadline.signal));
            } catch (err) {
                if (best) return best;   //an earlier attempt already passed the rules
                throw err;               //unchecked recipes are never returned
            }
            if (verdict.valid) {
                //names spelled as in the database, diet labels worked out from the ingredients.
                //the ingredient order is unchanged, so the model's USDA lookup names still line up
                recipe = {
                    ...verdict.recipe,
                    ingredients: verdict.recipe.ingredients.map((ing, i) =>
                        ({ ...ing, lookup: check.data.ingredients[i].lookup })),
                };
            } else {
                ruleProblems = verdict.problems;
            }
        }

        if (recipe) {
            const { sources, ...macros } = await timed(`nutrition calc ${attempt}`, () =>
                computeNutrition(recipe.ingredients, recipe.servings, deadline.signal));
            //an ingredient without data counts as unknown, not zero: the totals can't be trusted against targets
            const noData = sources.filter((s) => !s.matchedFood).map((s) => s.ingredient);
            const misses = noData.length > 0 && targets.length > 0
                ? [`Can't check nutrition targets: no nutrition data for ${noData.join(", ")}`]
                : checkTargets(macros, targets);

            best = {
                recipe: { ...recipe, ...macros },
                nutritionSources: sources,
                nutritionComplete: noData.length === 0,
                toolsUsed,
                targetsMet: misses.length === 0,
                targetMisses: misses,
            };
            //missing data is not something the model can fix, so don't ask it to try again
            if (misses.length === 0 || noData.length > 0 || attempt === MAX_ATTEMPTS) return best;

            //code measured the recipe exactly; tell the model what to fix
            messages.push({ role: "assistant", content: reply });
            messages.push({
                role: "user",
                content: `Our calculation from USDA data for ONE serving: ${macros.calories} kcal, ${macros.protein} g protein, ` +
                    `${macros.fat} g fat, ${macros.carbs} g carbs. It misses: ${misses.join("; ")}. ` +
                    `Adjust ingredient quantities and/or servings and return the full corrected JSON object.`,
            });
            continue;
        }

        //tell the model exactly what was wrong: zod's messages for a bad shape, the rule problems otherwise
        const problems = check.success
            ? ruleProblems.join(" ")
            : check.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; ");
        messages.push({ role: "assistant", content: reply });
        messages.push({
            role: "user",
            content: (check.success ? "That recipe breaks FoodForge's rules: " : "That JSON is invalid: ") +
                problems + " Return the corrected full JSON object.",
        });
    }

    if (best) {
        return best;   //a valid recipe exists, even if the very last attempt was broken
    }

    //status 502 = "the service we depend on (the AI) gave a bad answer"; the route uses it
    throw Object.assign(new Error("The AI returned an invalid recipe."), { status: 502 });

}

module.exports = { runAgent };