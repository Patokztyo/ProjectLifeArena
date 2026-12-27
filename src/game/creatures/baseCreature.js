export function setCreature(
    newName,
    newHealth,
    newAttack,
    newTorpor,
    newRarity,
    newType,
    newHabitat,
    newFamily,
    newDiet,
    newProduction,
    newAbilityText,
    newAbilityID
) {
    const creature = {
        name: newName,
        health: newHealth,
        actualHealth: newHealth,
        attack: newAttack,
        actualAtttack: newAttack,
        torpor: newTorpor,
        rarity: newRarity,
        type: newType,
        habitat: newHabitat,
        family: newFamily,
        diet: newDiet,
        production: newProduction,
        abilityText: newAbilityText,
        abilityID: newAbilityID,
        firstTurn: 0,
    };

    return creature;
}

// Campos que forman la "forma" de una criatura (lo que cambia al transformarse)
const FORM_FIELDS = [
    "name", "rarity", "type", "habitat", "diet", "torpor",
    "production", "abilityText", "abilityID", "family"
];

// Copia la forma actual de una criatura
export function readForm(creature) {

    const form = {};

    for (const field of FORM_FIELDS) {
        if (creature[field] !== undefined) {
            form[field] = field === "production" ? [...creature[field]] : creature[field];
        }
    }

    return form;
}

// Pone una forma sobre una criatura sin tocar nada más
export function applyForm(creature, form) {

    for (const field of FORM_FIELDS) {
        if (form[field] !== undefined) {
            creature[field] = field === "production" ? [...form[field]] : form[field];
        }
    }
}