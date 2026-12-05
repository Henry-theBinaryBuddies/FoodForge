import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useNavigate } from "react-router";
import RecipeForm from "../components/RecipeForm.jsx";
import apiRequest from "../services/api.js";
import "./Recipes.css";

function RecipeEditor() {
    const location = useLocation();
    const navigate = useNavigate();

    const { id } = useParams();
    const isEditing = Boolean(id);
    const [existingRecipe, setExistingRecipe] = useState(null);
    const draft = isEditing ? existingRecipe : location.state?.draft;

    const [isLoadingRecipe, setIsLoadingRecipe] = useState(isEditing);
    const [recipeError, setRecipeError] = useState("");
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [savedRecipe, setSavedRecipe] = useState(null);


    async function saveDraft(payload) {
        setIsSaving(true);
        setSaveError("");
        try {
            const data = await apiRequest(
                isEditing ? `/api/recipes/${encodeURIComponent(id)}` : "/api/recipes",
                {
                    method: isEditing ? "PUT" : "POST",
                    headers: { "Content-Type": "application/json" },
                    // only a draft that came from the assistant is saved as an AI recipe
                    body: JSON.stringify(isEditing ? payload : { ...payload, aiGenerated: draft?.aiGenerated === true }),
                }
            );
            if (!data?.recipe) throw new Error("The server did not confirm the saved recipe.");
            setSavedRecipe(data.recipe);
        } catch (err) {
            setSaveError(err.message || "Could not save the recipe. Please try again.");
        } finally {
            setIsSaving(false);
        }
    }

    const [options, setOptions] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!isEditing) return;

        const controller = new AbortController();

        async function loadRecipe() {
            setIsLoadingRecipe(true);
            setRecipeError("");
            setExistingRecipe(null);

            try {
                const data = await apiRequest(
                    `/api/recipes/${encodeURIComponent(id)}`,
                    { signal: controller.signal }
                );

                if (!data?.recipe) {
                    throw new Error("The server returned no recipe.");
                }

                if (data.recipe.source === "seed") {
                    throw new Error("Starter recipes cannot be edited.");
                }

                if (!controller.signal.aborted) {
                    setExistingRecipe(data.recipe);
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    setRecipeError(
                        err.message || "Could not load this recipe."
                    );
                }
            } finally {
                if (!controller.signal.aborted) {
                    setIsLoadingRecipe(false);
                }
            }
        }

        loadRecipe();
        return () => controller.abort();
    }, [id, isEditing]);

    useEffect(() => {
        if (!draft) return;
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
    }, [attempt, draft]);

        if (isEditing && (isLoadingRecipe || recipeError)) {
            return (
                <main className="recipes">
                    <h1>Edit Recipe</h1>
                    {isLoadingRecipe ? (
                        <p role="status">Loading recipe...</p>
                    ) : (
                        <p role="alert">{recipeError}</p>
                    )}
                    <Link to="/library" className="recipe-back-link">
                        Back to Recipe Library
                    </Link>
                </main>
            );
        }

    if (!draft) return (
        <main className="recipes">
            <h1>No Recipe Draft</h1>
            <p>Generate a recipe, then choose Review and Save.</p>
            <Link to="/">Choose Ingredients</Link>
        </main>
    );

    if (savedRecipe) return (
        <main className="recipes">
            <h1>{isEditing ? "Recipe Updated" : "Recipe Saved"}</h1>
            <p role="status">{savedRecipe.name} {isEditing ? "was updated." : "was saved to the recipe library."}</p>
            <Link to={`/library/${savedRecipe.recipeID}`} className="recipe-back-link">View Saved Recipe</Link>
        </main>
    );


    return (
        <main className="recipes">
            <h1>{isEditing ? "Edit Recipe" : "Review Recipe Draft"}</h1>
            <p>{isEditing ? "Update this recipe, then save your changes."
                : "Review and edit this recipe before saving. It has not been saved yet."}</p>
            {isLoading ? <p role="status">Loading recipe options...</p> : error ? (
                <>
                    <p role="alert">{error}</p>
                    <button type="button" className="recipe-back-link"
                        onClick={() => setAttempt((previous) => previous + 1)}>
                        Retry loading options
                    </button>
                </>
            ) : options && (
                <RecipeForm initialRecipe={draft} {...options}
                    onSubmit={saveDraft} isSaving={isSaving} error={saveError}
                    submitLabel={isEditing ? "Save Changes" : "Save Recipe"}
                    onCancel={() => navigate(isEditing ? `/library/${id}` : "/library")} />
            )}
        </main>
    );
}

//Remount the editor when moving between recipes so form state never belongs to a previous id.
function CreateRecipe() {
    const { id } = useParams();
    const location = useLocation();
    return <RecipeEditor key={id ? `edit-${id}` : location.key} />;
}

export default CreateRecipe;
