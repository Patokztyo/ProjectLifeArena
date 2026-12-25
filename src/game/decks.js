import { generateDeck, searchForDeck } from "./generateDeck";
import { buildSavedDeck } from "./deckStore.js";

// Mazos que el jugador puede preseleccionar en el lobby online.
// Para añadir uno: agrega su id aquí, en server/deckIds.js y en buildDeck.
export const DECK_OPTIONS = [
    { id: "procedural", name: "Procedural" },
    // { id: "flyers", name: "Voladores" },
    // { id: "status", name: "Alquimia" },
    // { id: "booster", name: "Poder" },
];

// Construye el mazo de un jugador según el id elegido.
// Un id desconocido usa el procedural (nunca deja la partida sin mazo).
export function buildDeck(deckId, creatures, utilities = []) {

    // Mazo personalizado: llega como { name, creatures, utilities }.
    if (deckId && typeof deckId === "object") {
        return buildSavedDeck(deckId, creatures, utilities);
    }

    switch (deckId) {

        // case "mi-mazo": return buildMiMazo(creatures);

        case "procedural":
        default:
            return generateDeck(creatures, utilities);
        
        // case "flyers":
        //     const deckFlyers = ["Archaeopteryx", "Dodo", "Sinomacrops", "Phiomia", "Utahraptor", "Meganeura", "Ichthyornis", "Dimorphodon", "Pteranodon", "Gallimimus", "Onyc", "Microraptor", "Pelagornis", "Desmodus", "Argentavis", "Tropeognathus", "Therizinosaurus", "Quetzalcoatlus"];
        //     return searchForDeck(creatures, deckFlyers);
        
        // case "status":
        //     const deckStatus = ["Dilophosaurus", "Dodo", "Sinomacrops", "Ovis", "Parasaurolophus", "Meganeura", "Beelzebufo", "Kairuku", "Diplocaulus", "Troodon", "Iguanodon", "Thylacoleo", "Baryonyx", "Purlovia", "Arthropleura", "Mammoth", "Cryolophosaurus", "Amargasaurus"];
        //     return searchForDeck(creatures, deckStatus);

        // case "booster":
        //     const deckBooster = ["Pachycephalosaurus", "Lystrosaurus", "Titanomyrma", "Archaeopteryx", "Utahraptor", "Ovis", "Troodon", "Hyaenodon", "Pteranodon", "Trilobite", "Triceratops", "Ankylosaurus", "Direwolf", "Megalosaurus", "Daeodon", "Woolly Rhino", "Therizinosaurus", "Yutyrannus"];
        //     return searchForDeck(creatures, deckBooster);
    }
}