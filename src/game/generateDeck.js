import { random } from "./random.js";

//40 criaturas
// const rarityDistribution = {
//     0: 18, // Común
//     1: 10, // Poco Común
//     2: 6,  // Raro
//     3: 4,  // Épico
//     4: 2   // Legendario
// };

// const raritySpeciesLimit = {
//     0: 6, // Común
//     1: 5, // Poco Común
//     2: 3, // Raro
//     3: 2, // Épico
//     4: 2  // Legendario
// };

//48 criaturas
// const rarityDistribution = {
//     0: 18, // Común
//     1: 12, // Poco Común
//     2: 9,  // Raro
//     3: 6,  // Épico
//     4: 3   // Legendario
// };

// const raritySpeciesLimit = {
//     0: 6, // Común
//     1: 4, // Poco Común
//     2: 3, // Raro
//     3: 3, // Épico
//     4: 3  // Legendario
// };

// const utilityDistribution = {
//     "Terreno": 3,
//     "Evento": 3,
//     "Consumible": 6,
// };

//54 Criaturas
const rarityDistribution = {
    0: 18, // Común
    1: 15, // Poco Común
    2: 12,  // Raro
    3: 6,  // Épico
    4: 3   // Legendario
};

const raritySpeciesLimit = {
    0: 6, // Común
    1: 5, // Poco Común
    2: 4, // Raro
    3: 3, // Épico
    4: 3  // Legendario
};

const utilityDistribution = {
    "Terreno": 2,
    "Evento": 2,
    "Consumible": 2,
};

//60 criaturas
// const rarityDistribution = {
//     0: 20, // Común
//     1: 16, // Poco Común
//     2: 12,  // Raro
//     3: 8,  // Épico
//     4: 4   // Legendario
// };

// const raritySpeciesLimit = {
//     0: 5, // Común
//     1: 4, // Poco Común
//     2: 4, // Raro
//     3: 4, // Épico
//     4: 2  // Legendario
// };

const resourceNames = [
    "Madera",
    "Piedra",
    "Piel",
    "Metal",
    "Polímero",
    "Baya",
    "Carne",
    "Huevo"
];

// Criaturas que NO pueden aparecer en un mazo procedural
const BANNED_CREATURES = new Set([
    "Gigantophis Enroscado",
    "Anomalocaris Desarrollado",
    "Compsognathus",
    "Gallimimus",
    "Plesiosaurus",
    "Megalodon",
    "Diplodocus",
    "Cretotrigona Obrera"
]);

// Utilidades que NO pueden aparecer en un mazo procedural (por nombre).
const BANNED_UTILITIES = new Set([
    "Brebaje Energético",
    "Carbonífero",
    "Silúrico",
    "Cráter de Chicxulub"
]);

const MAX_ATTEMPTS = 5000;

export function generateDeck(allCreatures, allUtilities = []) {
    // Quitar las criaturas prohibidas antes de hacer cualquier otra cosa.
    const creatures = allCreatures.filter(
        creature => !BANNED_CREATURES.has(creature.name)
    );

    // Quitar también las utilidades prohibidas.
    const utilities = allUtilities.filter(
        utility => !BANNED_UTILITIES.has(utility.name)
    );

    for (const name of BANNED_CREATURES) {
        if (!allCreatures.some(creature => creature.name === name)) {
            console.warn(`BANNED_CREATURES: no existe ninguna criatura llamada "${name}".`);
        }
    }

    for (const name of BANNED_UTILITIES) {
        if (!allUtilities.some(utility => utility.name === name)) {
            console.warn(`BANNED_UTILITIES: no existe ninguna utilidad llamada "${name}".`);
        }
    }

    // Comprobar que existan criaturas productoras de todos los recursos.
    for (let i = 0; i < resourceNames.length; i++) {

        const hasProducer = creatures.some(
            creature => Number(creature.production?.[i] ?? 0) > 0
        );

        if (!hasProducer) {
            throw new Error(
                `No existen criaturas que produzcan ${resourceNames[i]}.`
            );
        }
    }

    // Intentar generar un mazo que cumpla todas las reglas.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {

        const deck = [];

        for (const [rarity, amount] of Object.entries(rarityDistribution)) {

            // Obtener las especies de esta rareza.
            const creaturesOfRarity = creatures.filter(
                creature => creature.rarity === Number(rarity)
            );

            if (creaturesOfRarity.length === 0) {
                throw new Error(
                    `No hay criaturas disponibles de rareza ${rarity}.`
                );
            }

            // Mezclar las especies disponibles.
            shuffle(creaturesOfRarity);

            // Calcular la cantidad máxima de especies
            // que permite repartir las cartas equitativamente.
            const speciesCount = getSpeciesCount(
                amount,
                raritySpeciesLimit[rarity],
                creaturesOfRarity.length
            );

            // Seleccionar las especies aleatoriamente.
            const selectedSpecies = creaturesOfRarity.slice(
                0,
                speciesCount
            );

            // Calcular las cartas que recibirá cada especie.
            const cardsPerSpecies = amount / speciesCount;

            // Agregar las cartas al mazo.
            for (const creature of selectedSpecies) {

                for (let i = 0; i < cardsPerSpecies; i++) {

                    deck.push({
                        ...creature,
                        production: [...creature.production]
                    });
                }
            }
        }

        // Comprobar que el mazo tenga los ocho recursos.
        if (hasAllResources(deck)) {

            // Añadir las cartas de utilidad (no afectan a la comprobación de recursos).
            deck.push(...pickUtilities(utilities));

            // Barajar todo el mazo.
            shuffle(deck);

            return deck;
        }
    }

    throw new Error(
        `No se pudo generar un mazo con los ocho recursos ` +
        `después de ${MAX_ATTEMPTS} intentos.`
    );
}

// Comprobar que exista al menos una carta productora de cada recurso.
function hasAllResources(deck) {

    for (let resourceIndex = 0; resourceIndex < resourceNames.length; resourceIndex++) {

        const hasProducer = deck.some(
            creature =>
                Number(creature.production?.[resourceIndex] ?? 0) > 0
        );

        if (!hasProducer) {
            return false;
        }
    }

    return true;
}

// Elegir las cartas de utilidad del mazo según utilityDistribution.
// Primero cartas distintas; si piden más de las que existen de ese tipo,
// se repiten parejo (6 Consumibles con 3 disponibles = 2 de cada una).
function pickUtilities(allUtilities) {

    if (allUtilities.length === 0) {
        return [];
    }

    const cards = [];

    for (const [type, amount] of Object.entries(utilityDistribution)) {

        const available = allUtilities.filter(utility => utility.type === type);

        if (available.length === 0) {
            console.warn(`No hay utilidades de tipo ${type}: el mazo llevará ${amount} cartas menos.`);
            continue;
        }

        shuffle(available);

        for (let i = 0; i < amount; i++) {

            const utility = available[i % available.length];

            // Cada copia lleva su propia duración restante.
            cards.push({ ...utility });
        }
    }

    return cards;
}

// Calcular cuántas especies pueden seleccionarse
// manteniendo una distribución equitativa.
function getSpeciesCount(amount, limit, available) {

    const maxSpecies = Math.min(amount, limit, available);

    for (let count = maxSpecies; count >= 1; count--) {

        if (amount % count === 0) {
            return count;
        }
    }

    return 1;
}

export function searchForDeck (creatures, deckNames) {
    const deck = [];

    for(const creatureName of deckNames) {
        for(const creature of creatures) {
            if(creatureName === creature.name) {
                const cardsPerSpecies = rarityDistribution[creature.rarity] / raritySpeciesLimit[creature.rarity];
                for(let i = 0; i < cardsPerSpecies; i++) {
                    deck.push({
                        ...creature,
                        production: [...creature.production]
                    });
                }
            }
        }
    }

    shuffle(deck);

    return deck;
}

// Barajar un arreglo.
export function shuffle(array) {

    for (let i = array.length - 1; i > 0; i--) {

        const randomIndex = Math.floor(
            random() * (i + 1)
        );

        [array[i], array[randomIndex]] =
            [array[randomIndex], array[i]];
    }
}
