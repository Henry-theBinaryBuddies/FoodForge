import './Recipes.css';
import {useRef, useState, useEffect, useCallback, useMemo} from 'react';
import { useLocation } from 'react-router';
import { Link } from 'react-router';
import RecipeCard from '../components/RecipeCard.jsx'
import apiRequest from '../services/api.js'



function Recipes(){

    const location = useLocation();

    const hasSearchResults = Array.isArray(location.state?.recipes);
    const initialRecipes = hasSearchResults ? location.state.recipes : [];
    const generationInputs = useMemo(() => ({
        ingredients: location.state?.ingredients,
        macros: location.state?.macros,
        foodPref: location.state?.foodPref
    }), [location.state]);

    const canGenerate = Array.isArray(generationInputs.ingredients)
        && generationInputs.macros
        && typeof generationInputs.macros  === "object"
        && !Array.isArray(generationInputs.macros)
        && generationInputs.foodPref
        && typeof generationInputs.foodPref === "object"
        && !Array.isArray(generationInputs.foodPref)
        && generationInputs.ingredients.length >= 2;

    const [recipes, setRecipes] = useState(initialRecipes);
    const [recipeIndex, setRecipeIndex] = useState(0);
    const [isGenerating, setIsGenerating] = useState(false);
    const [generationError, setGenerationError] = useState("");
    const [canRetry, setCanRetry] = useState(false);
    const generationInFlight = useRef(false);
    const autoGenerationStarted = useRef(false);
    //the request in progress; aborting it makes the backend stop the AI run too
    const generationController = useRef(null);

    const generateRecipe = useCallback(async () => {
        if (!canGenerate) {
            setGenerationError("Your selections are missing. Return to ingredients and submit again.")
            return;
        }
        if (generationInFlight.current) {
            return;
        }
        generationInFlight.current = true;
        const controller = new AbortController();
        generationController.current = controller;
        setIsGenerating(true);
        setGenerationError("");
        setCanRetry(false);

        try {
            const data = await apiRequest("/api/assistant/recipe", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(generationInputs),
                signal: controller.signal
            });

            if (!data?.recipe) {
                setCanRetry(true);
                setGenerationError("The assistant returned no recipe. Please try again.");
                return;
            }

            const newRecipe = {
                ...data.recipe,
                aiGenerated: data.aiGenerated,
                isDraft: data.saved === false && !data.alreadyInDatabase,
                targetsMet: data.targetsMet,
                targetMisses: data.targetMisses,
                nutritionComplete: data.nutritionComplete,
                nutritionSources: data.nutritionSources,
                toolsUsed: data.toolsUsed
            };

            setRecipes((previous) => [...previous, newRecipe]);
            setRecipeIndex(recipes.length);
        } catch (error) {
            //cancelled on purpose (the user left the page): not an error to show
            if (error.name === "AbortError") {
                return;
            }
            setCanRetry(
                error.status == null ||
                error.status === 429 ||
                error.status >= 500
            );
            setGenerationError(
                error.message || "Could not generate a recipe. Please try again."
            );
        } finally {
            //only the latest request may clear the flags (an aborted one may finish after a newer one started)
            if (generationController.current === controller) {
                generationController.current = null;
                generationInFlight.current = false;
                setIsGenerating(false);
            }
        }
    }, [canGenerate, generationInputs, recipes]);

    //CANCELLATION: leaving the page aborts the request, so the backend stops the AI run
    //(saves Groq tokens). Resetting the flags lets a remount start again: in development,
    //StrictMode mounts, unmounts and remounts once, which would otherwise cancel the first run for good
    useEffect(() => {
        return () => {
            generationController.current?.abort();
            generationController.current = null;
            generationInFlight.current = false;
            autoGenerationStarted.current = false;
        };
    }, []);

    useEffect(() => {
            if (!hasSearchResults || !canGenerate || recipes.length >0 || autoGenerationStarted.current) {
                return;
            }
            autoGenerationStarted.current = true;
            generateRecipe();
        }, [hasSearchResults, canGenerate, recipes.length, generateRecipe]);

    return (
        <main className="recipes">
            <h1>Recipe Results</h1>
            {isGenerating && (
                <p role="status"> Generating a recipe from your selections</p>
            )}

            {generationError !== "" && (
                <>
                    <p role="alert">{ generationError }</p>
                    {canGenerate && canRetry &&
                        (<button
                            type="button"
                            className="recipe-back-link"
                            onClick={generateRecipe}
                            disabled={isGenerating}
                        >
                            Retry Generation?
                        </button>)
                    }
                </>
            )}

            {recipes.length === 0 ? (
                <>
                    <p>
                        {hasSearchResults
                            ? "No recipes match your ingredients and preferences."
                            : "Choose your ingredients to find recipes."}
                    </p>
                    {(recipes.length === 0 || (generationError !== "" && !canRetry)) && (
                        <Link to="/" className="recipe-back-link">
                            Back to Ingredients
                        </Link>
                    )}
                </>
            ) : (
                <RecipeCard recipe={recipes[recipeIndex]} />
            )}
            {recipes[recipeIndex]?.isDraft && (
                <Link to="/library/new" className="recipe-back-link"
                    state={{ draft: recipes[recipeIndex] }}>
                    Review and Save
                </Link>
            )}
            {recipes.length > 0 && (
                <div className="recipe-navigation">
                    <button
                        aria-label="Previous recipe"
                        type="button"
                        className="recipe-arrow"
                        onClick={() => setRecipeIndex((previous) => previous - 1)}
                        disabled={recipeIndex <= 0 }
                    >←</button>
                    {recipeIndex < recipes.length - 1 ? (
                        <button
                            aria-label="Next recipe"
                            type="button"
                            className="recipe-arrow"
                            onClick={() => setRecipeIndex((previous) => previous + 1)}
                        >→</button>
                        ) : (
                            generationError === "" && (
                                <button
                                    aria-label="Generate AI Recipe"
                                    className="recipe-back-link"
                                    type="button"
                                    disabled={isGenerating || !canGenerate}
                                    onClick={() => generateRecipe()}
                                >
                                    Generate AI Recipe
                                </button>
                            )
                        )
                    }
                </div>
            )}
        </main>
    );
}

export default Recipes;