import { useRef, useState } from "react";
import "./RecipeForm.css";

function RecipeForm({
                        initialRecipe,
                        cuisines = [],
                        ingredientOptions = [],
                        pantryStaples = [],
                        flavorOptions = [],
                        onSubmit,
                        onCancel,
                        isSaving = false,
                        error = "",
                        submitLabel = "Save Recipe",
                    }) {
    const nextRowId = useRef(0);

    const [name, setName] = useState(initialRecipe?.name ?? "");
    const [description, setDescription] = useState(
        initialRecipe?.description ?? ""
    );
    const [instructions, setInstructions] = useState(
        initialRecipe?.instructions ?? ""
    );
    const [servings, setServings] = useState(
        initialRecipe?.servings ?? 1
    );
    const [cuisine, setCuisine] = useState(
        initialRecipe?.cuisine ?? ""
    );
    const [flavors, setFlavors] = useState(
        () => [...(initialRecipe?.flavors ?? [])]
    );
    const [ingredients, setIngredients] = useState(() =>
        (initialRecipe?.ingredients ?? []).map((ingredient, index) => ({
            rowId: `initial-${index}`,
            name: ingredient.name,
            quantity: ingredient.quantity ?? "",
            unit: ingredient.unit ?? "",
            // USDA search name from the AI draft (e.g. "chicken breast"), so saved nutrition matches the draft
            lookup: ingredient.lookup ?? null,
        }))
    );
    const [validationError, setValidationError] = useState("");

    // Editing dismisses obsolete local errors; server errors stay independently visible.
    function clearValidationError() {
        setValidationError("");
    }

    // Accept option objects or plain names.
    function optionName(option) {
        return typeof option === "string" ? option : option.name;
    }

    const ingredientNames = [
        ...new Set(
            [...ingredientOptions, ...pantryStaples].map(optionName)
        ),
    ].sort();

    const cuisineNames = cuisines.map(optionName);
    const flavorNames = flavorOptions.map(optionName);
    const stapleNames = new Set(pantryStaples.map(optionName));

    function updateIngredient(rowId, field, value) {
        setIngredients((previous) =>
            previous.map((ingredient) =>
                ingredient.rowId === rowId
                    // a renamed ingredient's old lookup would describe the wrong food, so drop it
                    ? { ...ingredient, [field]: value, ...(field === "name" && { lookup: null }) }
                    : ingredient
            )
        );
    }

    function addIngredient() {
        const rowId = `added-${nextRowId.current++}`;

        setIngredients((previous) => [
            ...previous,
            { rowId, name: "", quantity: "", unit: "g" },
        ]);
    }

    function removeIngredient(rowId) {
        setIngredients((previous) =>
            previous.filter((ingredient) => ingredient.rowId !== rowId)
        );
    }

    function toggleFlavor(flavor) {
        setFlavors((previous) =>
            previous.includes(flavor)
                ? previous.filter((value) => value !== flavor)
                : [...previous, flavor]
        );
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (isSaving) return;

        setValidationError("");

        const cleanedName = name.trim();
        const cleanedInstructions = instructions.trim();
        const servingCount = Number(servings);

        if (!cleanedName || cleanedName.length > 100) {
            setValidationError("Enter a recipe name of 1–100 characters.");
            return;
        }

        if (
            !cleanedInstructions ||
            cleanedInstructions.length > 5000
        ) {
            setValidationError(
                "Enter instructions of 1–5000 characters."
            );
            return;
        }

        if (
            !Number.isInteger(servingCount) ||
            servingCount < 1 ||
            servingCount > 12
        ) {
            setValidationError("Servings must be a whole number from 1–12.");
            return;
        }

        if (!cuisineNames.includes(cuisine)) {
            setValidationError("Choose a supported cuisine.");
            return;
        }

        if (ingredients.length < 1 || ingredients.length > 20) {
            setValidationError("Include between 1 and 20 ingredients.");
            return;
        }

        const cleanedIngredients = ingredients.map((ingredient) => ({
            name: ingredient.name,
            quantity: Number(ingredient.quantity),
            unit: ingredient.unit,
            ...(ingredient.lookup && { lookup: ingredient.lookup }),
        }));

        const invalidIngredient = cleanedIngredients.some(
            (ingredient) =>
                !ingredientNames.includes(ingredient.name) ||
                !Number.isFinite(ingredient.quantity) ||
                ingredient.quantity <= 0 ||
                !["g", "ml"].includes(ingredient.unit)
        );

        if (invalidIngredient) {
            setValidationError(
                "Each ingredient needs a supported name, a positive quantity, and g or ml."
            );
            return;
        }

        const names = cleanedIngredients.map((ingredient) =>
            ingredient.name.toLowerCase()
        );

        if (new Set(names).size !== names.length) {
            setValidationError("Each ingredient can appear only once.");
            return;
        }

        if (
            cleanedIngredients.every((ingredient) =>
                stapleNames.has(ingredient.name)
            )
        ) {
            setValidationError(
                "Include at least one ingredient that is not a pantry staple."
            );
            return;
        }

        if (flavors.some((flavor) => !flavorNames.includes(flavor))) {
            setValidationError("Choose only supported flavors.");
            return;
        }

        if (!onSubmit) {
            setValidationError("Saving is not connected yet.");
            return;
        }

        // Only editable fields: the server calculates nutrition and diets.
        const payload = {
            name: cleanedName,
            description: description.trim(),
            instructions: cleanedInstructions,
            cuisine,
            servings: servingCount,
            ingredients: cleanedIngredients,
            flavors,
        };

        try {
            await onSubmit(payload);
        } catch (err) {
            setValidationError(err.message || "Could not save the recipe.");
        }
    }

    return (
        <form className="recipe-form" onSubmit={handleSubmit} onChange={clearValidationError}>
            <fieldset disabled={isSaving} className="recipe-form-fields">
                <legend>Recipe details</legend>

                <label htmlFor="recipe-name">Recipe name</label>
                <input
                    id="recipe-name"
                    name="name"
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={100}
                    required
                />

                <label htmlFor="recipe-description">Description</label>
                <textarea
                    id="recipe-description"
                    name="description"
                    value={description}
                    onChange={(event) =>
                        setDescription(event.target.value)
                    }
                    rows={3}
                />

                <label htmlFor="recipe-cuisine">Cuisine</label>
                <select
                    id="recipe-cuisine"
                    name="cuisine"
                    value={cuisine}
                    onChange={(event) => setCuisine(event.target.value)}
                    required
                >
                    <option value="">Select a cuisine</option>
                    {cuisine &&
                        !cuisineNames.includes(cuisine) && (
                            <option value={cuisine} disabled>
                                {cuisine} — unavailable
                            </option>
                        )}
                    {cuisineNames.map((value) => (
                        <option key={value} value={value}>
                            {value}
                        </option>
                    ))}
                </select>

                <label htmlFor="recipe-servings">Servings</label>
                <input
                    id="recipe-servings"
                    name="servings"
                    type="number"
                    min={1}
                    max={12}
                    step={1}
                    value={servings}
                    onChange={(event) => setServings(event.target.value)}
                    required
                />

                <p>
                    Ingredient quantities cover the whole recipe.
                    Changing servings does not scale quantities.
                    Changing units does not convert quantities.
                </p>

                <fieldset>
                    <legend>Ingredients</legend>

                    {ingredients.map((ingredient) => (
                        <div
                            className="ingredient-form-row"
                            key={ingredient.rowId}
                        >
                            <label
                                htmlFor={`ingredient-name-${ingredient.rowId}`}
                            >
                                Ingredient
                            </label>
                            <select
                                id={`ingredient-name-${ingredient.rowId}`}
                                value={ingredient.name}
                                onChange={(event) =>
                                    updateIngredient(
                                        ingredient.rowId,
                                        "name",
                                        event.target.value
                                    )
                                }
                                required
                            >
                                <option value="">Select ingredient</option>
                                {ingredient.name &&
                                    !ingredientNames.includes(
                                        ingredient.name
                                    ) && (
                                        <option
                                            value={ingredient.name}
                                            disabled
                                        >
                                            {ingredient.name} — unavailable
                                        </option>
                                    )}
                                {ingredientNames.map((value) => (
                                    <option key={value} value={value}>
                                        {value}
                                    </option>
                                ))}
                            </select>

                            <label
                                htmlFor={`ingredient-quantity-${ingredient.rowId}`}
                            >
                                Quantity
                            </label>
                            <input
                                id={`ingredient-quantity-${ingredient.rowId}`}
                                type="number"
                                min={0}
                                step="any"
                                value={ingredient.quantity}
                                onChange={(event) =>
                                    updateIngredient(
                                        ingredient.rowId,
                                        "quantity",
                                        event.target.value
                                    )
                                }
                                required
                            />

                            <label
                                htmlFor={`ingredient-unit-${ingredient.rowId}`}
                            >
                                Unit
                            </label>
                            <select
                                id={`ingredient-unit-${ingredient.rowId}`}
                                value={ingredient.unit}
                                onChange={(event) =>
                                    updateIngredient(
                                        ingredient.rowId,
                                        "unit",
                                        event.target.value
                                    )
                                }
                                required
                            >
                                <option value="">Select unit</option>
                                {ingredient.unit &&
                                    !["g", "ml"].includes(
                                        ingredient.unit
                                    ) && (
                                        <option
                                            value={ingredient.unit}
                                            disabled
                                        >
                                            {ingredient.unit} — convert first
                                        </option>
                                    )}
                                <option value="g">g</option>
                                <option value="ml">ml</option>
                            </select>

                            <button
                                type="button"
                                onClick={() =>
                                    removeIngredient(ingredient.rowId)
                                }
                                aria-label={`Remove ${ingredient.name || "ingredient"}`}
                            >
                                Remove
                            </button>
                        </div>
                    ))}

                    <button
                        type="button"
                        onClick={addIngredient}
                        disabled={ingredients.length >= 20}
                    >
                        Add ingredient
                    </button>
                </fieldset>

                <fieldset>
                    <legend>Flavors — optional</legend>
                    {flavorNames.map((flavor) => (
                        <label key={flavor} className="flavor-option">
                            <input
                                type="checkbox"
                                checked={flavors.includes(flavor)}
                                onChange={() => toggleFlavor(flavor)}
                            />
                            {flavor}
                        </label>
                    ))}
                </fieldset>

                <label htmlFor="recipe-instructions">Instructions</label>
                <textarea
                    id="recipe-instructions"
                    name="instructions"
                    value={instructions}
                    onChange={(event) =>
                        setInstructions(event.target.value)
                    }
                    maxLength={5000}
                    rows={8}
                    required
                />
            </fieldset>

            {validationError && <p role="alert">{validationError}</p>}
            {error && error !== validationError && <p role="alert">{error}</p>}
            {!onSubmit && (
                <p role="status">Saving is not connected yet. You can review and edit this sample draft.</p>
            )}

            <p>
                Nutrition and diet labels are recalculated by the server
                when saved.
            </p>

            <div className="form-actions">
                {onCancel && (
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={isSaving}
                    >
                        Cancel
                    </button>
                )}
                <button
                    type="submit"
                    disabled={isSaving || !onSubmit}
                >
                    {isSaving ? "Saving…" : submitLabel}
                </button>
            </div>
        </form>
    );
}

export default RecipeForm;