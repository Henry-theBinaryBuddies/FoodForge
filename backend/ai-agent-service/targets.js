//which nutrition field each macro category checks
const FIELD = { Calories: "calories", Protein: "protein", Fat: "fat", Carbohydrates: "carbs" };
const KCAL_PER_GRAM = { protein: 4, fat: 9, carbs: 4 };   //for "% of calories" targets

//"<400" -> { max: 400 }   "400-599" -> { min: 400, max: 599 }   "800+" -> { min: 800 }
//"<25% of cal" -> { max: 25, percent: true }
function parseRange(text) {
    const percent = text.includes("%");
    const nums = (text.match(/\d+/g) ?? []).map(Number);
    if (text.startsWith("<")) return { max: nums[0], percent };
    if (text.startsWith(">") || text.includes("+")) return { min: nums[0], percent };
    return { min: nums[0], max: nums[1], percent };
}

//the user's choices, e.g. { Calories: "Low", Protein: null }, become checkable targets
function buildTargets(macros, macroRanges) {
    return Object.entries(macros)
        .filter(([, choice]) => choice)
        .map(([name, choice]) => ({
            name,
            choice,
            text: macroRanges[name][choice],
            field: FIELD[name],
            ...parseRange(macroRanges[name][choice]),
        }));
}

//returns a list of misses (empty = every target met)
function checkTargets(nutrition, targets) {
    const misses = [];
    for (const t of targets) {
        let value = nutrition[t.field];
        let unit = t.field === "calories" ? " kcal" : " g";
        if (t.percent) {   //e.g. fat as a % of calories
            value = Math.round((value * KCAL_PER_GRAM[t.field] / nutrition.calories) * 100);
            unit = "% of calories";
        }
        if ((t.min !== undefined && value < t.min) || (t.max !== undefined && value > t.max)) {
            misses.push(`${t.name} is ${value}${unit} per serving, target is ${t.choice} (${t.text})`);
        }
    }
    return misses;
}

module.exports = { buildTargets, checkTargets };