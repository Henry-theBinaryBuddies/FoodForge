import Header from "./components/Header.jsx";
import { Routes, Route } from "react-router";
import About from "./pages/About.jsx";
import Home from "./pages/Home.jsx";
import Recipes from "./pages/Recipes.jsx";
import RecipeLibrary from "./pages/RecipeLibrary.jsx";
import RecipeDetail from "./pages/RecipeDetail.jsx";
import CreateRecipe from "./pages/CreateRecipe.jsx";

import "./App.css";

function App() {
  return (
      <>
        <Header />

        <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/about" element={<About />} />
            <Route path="/recipes" element={<Recipes />} />
            <Route path="/library" element={<RecipeLibrary />} />
            <Route path="/library/new" element={<CreateRecipe />} />
            <Route path="/library/:id/edit" element={<CreateRecipe />} />
            <Route path="/library/:id" element={<RecipeDetail />} />
        </Routes>
          <footer className="app-footer">FoodForge · Hungry, Hungry Hippos</footer>
      </>
  );
}

export default App;