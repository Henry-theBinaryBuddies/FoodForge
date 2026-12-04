import './Recipes.css';
import {useRef, useState, useEffect, useCallback, useMemo} from 'react';
import { useLocation } from 'react-router';
import { Link } from 'react-router';
import RecipeCard from '../components/RecipeCard.jsx'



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

    const generateRecipe = useCallback(async () => {
        if (!canGenerate) {
            setGenerationError("Your selections are missing. Return to ingredients and submit again.")
            return;
        }
        if (generationInFlight.current) {
            return;
        }
        generationInFlight.current = true;
        setIsGenerating(true);
        setGenerationError("");
        setCanRetry(false);

        try {
            const previousRecipes = recipes.map((recipe) => ({
                name: recipe.name,
                ingredients: recipe.ingredients.map((ingredient) => ingredient.name),
            }));
            const response = await fetch("/api/assistant/recipe", {
                method: "POST",
                headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify(generationInputs),
            });

            const data = await response.json();
            if (!response.ok) {
                let errorMessage = data.error || "Could not generate a recipe. Please try again.";
                if (Array.isArray(data.details)) {
                    errorMessage += ` ${data.details.join(' ')}`;
                }
                setGenerationError(errorMessage);
                if (response.status === 429 || response.status >= 500) {
                    setCanRetry(true);
                }
                return;
            }
            if (!data.recipe) {
                setCanRetry(true);
                setGenerationError("The assistant returned no recipe. Please try again.");
                return;
            }
            const newRecipe = {
                ...data.recipe,
                aiGenerated: data.aiGenerated,
                targetsMet: data.targetsMet,
                targetMisses: data.targetMisses
            };
            setRecipes((previous) => [...previous, newRecipe]);
            setRecipeIndex(recipes.length);
        } catch (error) {
            setCanRetry(true);
            setGenerationError(error.message || "Could not generate a recipe. Please try again.");
        } finally {
            generationInFlight.current = false;
            setIsGenerating(false);
        }
    }, [canGenerate, generationInputs, recipes]);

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
                        </button>)}

                    {!canRetry && (
                        <Link to="/" className="recipe-back-link">
                            Back to Ingredients
                        </Link>
                    )}
                </>
            )}

            {recipes.length === 0 ? (
                <>
                    <p>
                        {hasSearchResults
                            ? "No recipes match your ingredients and preferences."
                            : "Choose your ingredients to find recipes."}
                    </p>
                    <Link to="/" className="recipe-back-link">
                        {hasSearchResults
                            ? "Back to the Ingredients"
                            : "Choose your Ingredients"}
                    </Link>
                </>
            ) : (
                <RecipeCard recipe={recipes[recipeIndex]} />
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