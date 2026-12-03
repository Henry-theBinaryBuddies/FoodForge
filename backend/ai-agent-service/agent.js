const Groq = require("groq-sdk");
const { computeNutrition } = require("./nutrition");
const { getToolSchemas, toolHandlers, getAllowedValues } = require("./tools");
const { buildRecipeSchema } = require("./recipeSchema");
const { checkTargets } = require("./targets");

const MAX_STEPS = 5;   //guardrail: never more than 5 rounds with Groq

//PHASE 1 instructions: how to research
const SYSTEM_PROMPT = `You are FoodForge's recipe assistant.
1. First use searchRecipes to check whether the database already has a recipe for the user's ingredients. If it does, recommend it.
2. If none matches, create a new recipe built around the user's ingredients. You may add a few basic extras (cooking oil, butter, garlic, soy sauce, spices).
3. Call getIngredientNutrition ONCE with every ingredient that adds calories, including extras like oil or butter, to confirm each one has USDA data.
   Use common, specific food names: "white rice" not "rice", "chicken breast" not "chicken", "olive oil" not "oil".
4. If a lookup fails, try one simpler name once; otherwise leave that ingredient out.
5. If the user gives nutrition targets, choose quantities and servings so ONE serving fits them, using the nutrition data you looked up.
6. When your research is finished, reply with only the word DONE. Do not write the recipe yet.`;

//PHASE 2 instructions: the exact shape RecipeCard.jsx renders, using only the app's allowed values
function recipeFormat({ ingredients, cuisines, diets, flavors }) {
    return `Research is over: do not call any more tools. Use only the data you already have
(nutrition is calculated by our code from your quantities, so do not include calories or macros). Now write the final recipe as a JSON object with exactly these keys:
- "name": string, the recipe title
- "description": string, one sentence
- "cuisine": one of ${JSON.stringify(cuisines)}
- "diets": array, only values from ${JSON.stringify(diets)}, and only ones the recipe truly meets (may be empty)
- "flavors": array, only values from ${JSON.stringify(flavors)}
- "servings": whole number
- "ingredients": array of objects { "name": string, "quantity": number, "unit": "g" or "ml", "lookup": string }.
  "quantity" is the weight in grams (or ml for liquids) of the raw or dry ingredient.
  "lookup" is the specific food name you used with getIngredientNutrition, e.g. "white rice".
  For "name", if the ingredient is in this list, spell it exactly as listed: ${JSON.stringify(ingredients)}
- "instructions": string, numbered steps like "1. ... 2. ..."
Return only the JSON object.`;
}

let groq;   //created on first use, so the server starts even without a key

async function runAgent(goal, targets = []) {
    groq ??= new Groq({ apiKey: process.env.GROQ_API_KEY });

    const messages = [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: goal },
    ];
    const toolsUsed = [];
    const allowed = await getAllowedValues();          //the app's ingredients, cuisines, diets, flavors
    const tools = await getToolSchemas();               //tool definitions, with the exact ingredient names
    const RecipeSchema = buildRecipeSchema(allowed);    //the check the final recipe must pass

    for (let step = 1; step <= MAX_STEPS; step++) {
        const completion = await groq.chat.completions.create({
            model: process.env.GROQ_MODEL,
            messages,
            tools,
        });
        const choice = completion.choices[0];
        messages.push(choice.message);

        //no tool requested: research is done, go write the recipe
        if (choice.finish_reason !== "tool_calls") break;

        //run every tool it asked for and add each result to the conversation
        for (const call of choice.message.tool_calls) {
            const args = JSON.parse(call.function.arguments);
            const handler = toolHandlers[call.function.name];
            const result = handler
                ? await handler(args)
                : { error: `Unknown tool '${call.function.name}'.` };

            toolsUsed.push({ tool: call.function.name, args });
            messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
    }

    //PHASE 2: write the recipe as JSON, check it, allow one correction
    messages.push({ role: "user", content: recipeFormat(allowed) });

    const MAX_ATTEMPTS = 3;
    let best = null;   //the latest valid recipe, in case later attempts fail

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        let final;
        try {
            final = await groq.chat.completions.create({
                model: process.env.GROQ_MODEL,
                messages,
                response_format: { type: "json_object" },   //Groq guarantees the reply is valid JSON
            });
        } catch (err) {
            const code = err.error?.error?.code;
            //tool_use_failed: it tried to call a tool, but there are none now
            //json_validate_failed: it ran out of tokens before finishing the JSON
            if (code !== "tool_use_failed" && code !== "json_validate_failed") throw err;   //429, 503... go to the caller
            messages.push({ role: "user", content: "Write the JSON recipe now, briefly, with no tool calls." });
            continue;
        }
        const reply = final.choices[0].message.content;
        const check = RecipeSchema.safeParse(JSON.parse(reply));

        if (check.success) {
            const recipe = check.data;
            const { sources, ...macros } = await computeNutrition(recipe.ingredients, recipe.servings);
            const misses = checkTargets(macros, targets);

            best = {
                recipe: { ...recipe, ...macros },
                nutritionSources: sources,
                toolsUsed,
                targetsMet: misses.length === 0,
                targetMisses: misses,
            };
            if (misses.length === 0 || attempt === MAX_ATTEMPTS) return best;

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

        //tell the model exactly what was wrong, using zod's own messages
        const problems = check.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; ");
        messages.push({ role: "assistant", content: reply });
        messages.push({ role: "user", content: "That JSON is invalid: " + problems + ". Return the corrected full JSON object." });
    }

        if (best){
            return best;   //a valid recipe exists, even if the very last attempt was broken
        } 

    //status 502 = "the service we depend on (the AI) gave a bad answer"; the route uses it
    throw Object.assign(new Error("The AI returned an invalid recipe."), { status: 502 });

}

module.exports = { runAgent };