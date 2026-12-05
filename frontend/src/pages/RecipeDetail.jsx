import { useEffect, useState } from "react";
import { Link, useParams, useNavigate } from "react-router";
import RecipeCard from "../components/RecipeCard.jsx";
import apiRequest from "../services/api.js";
import "./Recipes.css";

function RecipeDetail() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [isDeleting, setIsDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState("");

    const [result, setResult] = useState({ id: null, recipe: null, error: "", status: null });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        async function loadRecipe() {
            try {
                const data = await apiRequest(`/api/recipes/${encodeURIComponent(id)}`, {
                    signal: controller.signal,
                });
                if (!data?.recipe || !Array.isArray(data.recipe.ingredients)) {
                    throw new Error("The server returned an invalid recipe.");
                }
                if (!controller.signal.aborted) {
                    setResult({ id, attempt, recipe: data.recipe, error: "", status: null });
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    setResult({ id, attempt, recipe: null, error: err.status === 404
                        ? "This recipe could not be found. It may have been deleted."
                        : err.message || "Could not load this recipe.", status: err.status });
                }
            }
        }
        loadRecipe();
        return () => controller.abort();
    }, [id, attempt]);

    async function deleteRecipe() {
        if (isDeleting || result.id !== id || !result.recipe || result.recipe.source === "seed") return;
        if (!window.confirm(`Delete "${result.recipe.name}"? This cannot be undone.`)) return;

        setIsDeleting(true);
        setDeleteError("");
        try {
            await apiRequest(`/api/recipes/${encodeURIComponent(id)}`, { method: "DELETE" });
            navigate("/library", {
                replace: true,
                state: { message: `${result.recipe.name} was deleted.` },
            });
        } catch (err) {
            setDeleteError(err.message || "Could not delete this recipe. Please try again.");
        } finally {
            setIsDeleting(false);
        }
    }

    return (
        <main className="recipes">
            <h1>Recipe Details</h1>
            {result.id !== id || result.attempt !== attempt ? <p role="status">Loading recipe...</p>
                : result.error ? (
                    <>
                        <p role="alert">{result.error}</p>
                        {result.status !== 404 && result.status !== 400 && (
                            <button type="button" className="recipe-back-link"
                                onClick={() => setAttempt((previous) => previous + 1)}>
                                Retry
                            </button>
                        )}
                    </>
                ) : result.recipe && <RecipeCard recipe={result.recipe} />}
            {result.id === id && result.attempt === attempt && result.recipe && (
                result.recipe.source === "seed" ? <p>Starter recipes are read-only.</p> : (
                    <>
                        {!isDeleting && (
                            <Link to={`/library/${id}/edit`} className="recipe-back-link">Edit Recipe</Link>
                        )}
                        <button type="button" className="recipe-back-link"
                            disabled={isDeleting} onClick={deleteRecipe}>
                            {isDeleting ? "Deleting..." : "Delete Recipe"}
                        </button>
                        {isDeleting && <p role="status">Deleting recipe...</p>}
                        {deleteError && <p role="alert">{deleteError}</p>}
                    </>
                )
            )}
            <Link to="/library" className="recipe-back-link">Back to Recipe Library</Link>
        </main>
    );
}

export default RecipeDetail;
