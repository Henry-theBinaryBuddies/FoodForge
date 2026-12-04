import {useState, useEffect} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import './Recipes.css';
import apiRequest from '../services/api.js';

function RecipeLibrary() {
    const location = useLocation();
    const navigate = useNavigate();
    const [recipes, setRecipes] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect( ()=> {
        let cancelled = false;

        async function loadRecipes() {
            try {
                const data = await apiRequest("/api/recipes");

                if (!Array.isArray(data?.recipes)) {
                    throw new Error("The server returned an invalid recipe list.");
                }

                if (!cancelled) {
                    setRecipes(data.recipes);
                }
            } catch (error) {
                if (!cancelled) {
                    setError(error.message || "Could not load recipes.");
                }
            } finally {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        }

        loadRecipes();

        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <main className="recipes">
            <h1>Recipe Library</h1>
            {location.state?.message && (
                <div>
                    <p role="status">{location.state.message}</p>
                    <button type="button" onClick={() => navigate("/library", { replace: true, state: null })}>
                        Dismiss
                    </button>
                </div>
            )}
            {isLoading ? <p role="status">Loading...</p> : error ? <p role="alert">{error}</p> : recipes.length === 0 ? <p>No saved recipes yet.</p> : recipes.map(recipe => (
                <p key={recipe.recipeID}>
                    <Link to={`/library/${recipe.recipeID}`}>{recipe.name}</Link>
                </p>
            ))}
        </main>
    );
}

export default RecipeLibrary;