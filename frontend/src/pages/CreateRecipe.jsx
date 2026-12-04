import { useEffect, useState } from "react";
import RecipeForm from "../components/RecipeForm.jsx";
import apiRequest from "../services/api.js";
import "./Recipes.css";

const sampleRecipe = {
    name: "Chicken and Rice Bowl",
    description: "A simple savory chicken and rice meal.",
    instructions: "1. Cook the rice.\n2. Cook the chicken thoroughly.\n3. Combine and serve.",
    servings: 2,
    cuisine: "Chinese",
    flavors: ["Savory"],
    ingredients: [
        { name: "Chicken", quantity: 150, unit: "g" },
        { name: "Rice", quantity: 60, unit: "g" },
        { name: "Broccoli", quantity: 100, unit: "g" },
    ],
};

function CreateRecipe() {
    const [options, setOptions] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        async function loadOptions() {
            setIsLoading(true);
            setError("");
            try {
                const [catalog, rules] = await Promise.all([
                    apiRequest("/api/options", { signal: controller.signal }),
                    apiRequest("/api/rules", { signal: controller.signal }),
                ]);
                const section = (name) => catalog?.foodPref?.find(
                    (category) => category.name === name
                )?.toggles;
                if (!Array.isArray(catalog?.ingredients)
                    || !catalog.ingredients.every((category) => Array.isArray(category.items))
                    || !Array.isArray(section("Cuisine"))
                    || !Array.isArray(section("Flavor Profile"))
                    || !Array.isArray(rules?.staples)) {
                    throw new Error("The server returned invalid recipe options.");
                }
                if (!controller.signal.aborted) {
                    setOptions({
                        cuisines: section("Cuisine"),
                        flavorOptions: section("Flavor Profile"),
                        ingredientOptions: catalog.ingredients.flatMap((category) => category.items),
                        pantryStaples: rules.staples,
                    });
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    setError(err.message || "Could not load recipe options.");
                }
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        }
        loadOptions();
        return () => controller.abort();
    }, [attempt]);

    return (
        <main className="recipes">
            <h1>Review Recipe Draft</h1>
            <p>This is a sample draft for testing the review form. It has not been saved.</p>
            {isLoading ? <p role="status">Loading recipe options...</p> : error ? (
                <>
                    <p role="alert">{error}</p>
                    <button type="button" className="recipe-back-link"
                        onClick={() => setAttempt((previous) => previous + 1)}>
                        Retry loading options
                    </button>
                </>
            ) : options && (
                <RecipeForm initialRecipe={sampleRecipe} {...options} />
            )}
        </main>
    );
}

export default CreateRecipe;
