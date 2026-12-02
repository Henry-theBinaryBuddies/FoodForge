import './Recipes.css';
import {useRef, useState} from 'react';
import { useLocation } from 'react-router';
import { Link } from 'react-router';
import RecipeCard from '../components/RecipeCard.jsx'



function Recipes(){

    const location = useLocation();

    const hasSearchResults = Array.isArray(location.state?.recipes);
    const recipes = hasSearchResults ? location.state.recipes : [];
    const generationInputs = {
        ingredients: location.state?.ingredients,
        macros: location.state?.macros,
        foodPref: location.state?.foodPref
    }

    const canGenerate = Array.isArray(generationInputs.ingredients)
        && generationInputs.macros
        && typeof generationInputs.macros  === "object"
        && !Array.isArray(generationInputs.macros)
        && generationInputs.foodPref
        && typeof generationInputs.foodPref === "object"
        && !Array.isArray(generationInputs.foodPref)
        && generationInputs.ingredients.length >= 2;

    const [recipeIndex, setRecipeIndex] = useState(0);
    const [isGenerating, setIsGenerating] = useState(false);
    const [generationError, setGenerationError] = useState("");
    const [generatedRecipe, setGeneratedRecipe] = useState(null);
    const generationInFlight = useRef(false);

    async function generateRecipe() {
        if (!canGenerate) {
            setGenerationError("Your selections are missing. Return to ingredients and submit again.")
            return;
        }
        if (generationInFlight.current) {
            setGenerationError("Generation is in progress");
            return;
        }
        generationInFlight.current;
        setIsGenerating(true);
        setGenerationError("");

        try {

        } catch (error) {
            const error = "Could not generate a recipe. Please try again.";
            console.log(error);
            setGenerationError(error);
        } finally {
            generationInFlight.current;
            setIsGenerating(false);
        }
    }

    return (
        <main className="recipes">
            <h1>Recipe Results</h1>
            {isGenerating && (
                <p role="status"> Generating a recipe from your selections</p>
            )}
            {!generationError.equals("") && (
                <p role="alert">{ generationError }</p>
            )
            }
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
                    : "Choose your Ingredients"
                    }

                </Link>
                </>)
                :  <RecipeCard recipe={recipes[recipeIndex]} />
            }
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
                    )
                        :

                        <button
                            aria-label="Generate AI Recipe"
                            className="recipe-back-link"
                            type="button"
                            disabled={isGenerating || !canGenerate}
                        >Generate AI Recipe</button>
                    }
                </div>
            )}
        </main>
    );
}

export default Recipes;