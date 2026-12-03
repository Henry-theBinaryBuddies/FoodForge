const { z } = require("zod");

//The shape RecipeCard.jsx renders; anything else from the model is rejected.
//It's built from the app's allowed values (GET /options), so cuisine, diets and flavors
//can only be values the frontend's filters know about.
function buildRecipeSchema({ cuisines, diets, flavors }) {
    return z.object({
        name: z.string().min(1),
        description: z.string(),
        cuisine: z.enum(cuisines),
        diets: z.array(z.enum(diets)),
        flavors: z.array(z.enum(flavors)),
        servings: z.number().int().positive().max(12),
        ingredients: z.array(z.object({
            name: z.string().min(1),
            quantity: z.number().positive(),
            unit: z.enum(["g", "ml"]),      //computeNutrition needs weights, so no "cups" or "cloves"
            lookup: z.string().min(1),       //the USDA search name, e.g. "white rice"
        })).min(1).max(15),
        instructions: z.string().min(1),
    });
}

module.exports = { buildRecipeSchema };
