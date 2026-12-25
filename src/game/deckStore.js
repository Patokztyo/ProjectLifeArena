import { BANNED_CREATURES, BANNED_UTILITIES, shuffle } from "./generateDeck.js";

// La clave lleva prefijo y versión: en GitHub Pages el almacenamiento es por
// dominio (usuario.github.io), no por ruta, y otros proyectos podrían compartirlo.
const STORAGE_KEY = "dinocards.decks.v1";
const FORMAT_VERSION = 1;
const rarityDistribution = { 0: 18, 1: 15, 2: 12, 3: 6, 4: 3 }

// Reglas del mazo. SON SUPUESTOS: ajusta los números a tu diseño.
// Las copias por rareza salen de tus mazos prearmados (distribución / especies).
export const DECK_RULES = {
    minCards: 40,
    maxCards: 60,
    maxUtilities: 6,
    maxCopiesUtility: 2,
    copiesByRarity: { 0: 3, 1: 3, 2: 3, 3: 2, 4: 1 },
    maxByRarity: rarityDistribution,
    requireAllResources: true,
    maxNameLength: 20,
    maxDecks: 5
};

// Mismo orden que creature.production.
const RESOURCE_NAMES = ["Madera", "Piedra", "Piel", "Metal", "Polímero", "Baya", "Carne", "Huevo"];
const RARITY_NAMES = ["Común", "Poco Común", "Raro", "Épico", "Legendario"];

// --------------------------------------------------
// Lectura y escritura (localStorage puede fallar: modo privado, cuota, etc.)
// --------------------------------------------------

const isCounts = value =>
    value !== null && typeof value === "object" && !Array.isArray(value);

const isDeckShape = deck =>
    deck && typeof deck.id === "string" && typeof deck.name === "string" &&
    isCounts(deck.creatures) && isCounts(deck.utilities);

// Deja solo cantidades enteras positivas.
function cleanCounts(counts) {

    const clean = {};

    for (const [name, amount] of Object.entries(counts ?? {})) {

        const number = Math.floor(Number(amount));

        if (Number.isFinite(number) && number > 0) {
            clean[name] = number;
        }
    }

    return clean;
}

function readAll() {

    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const data = raw ? JSON.parse(raw) : [];

        return Array.isArray(data) ? data.filter(isDeckShape) : [];

    } catch {
        return [];
    }
}

function writeAll(decks) {

    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(decks));
        return true;

    } catch (error) {
        console.error("No se pudieron guardar los mazos:", error);
        return false;
    }
}

// Math.random a propósito: esto no es lógica de partida, así que no debe
// consumir el random() con semilla del juego.
function newId() {
    return globalThis.crypto?.randomUUID?.() ??
        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// --------------------------------------------------
// API de mazos guardados
// --------------------------------------------------

export function listDecks() {
    return readAll();
}

export function getDeck(id) {
    return readAll().find(deck => deck.id === id) ?? null;
}

// Crea (sin id) o actualiza (con id). Se pueden guardar mazos incompletos:
// la validación se hace aparte, al elegirlos para jugar.
export function saveDeck({ id = null, name, creatures = {}, utilities = {} }) {

    const cleanName = String(name ?? "").trim().slice(0, DECK_RULES.maxNameLength);

    if (!cleanName) {
        return { success: false, message: "El mazo necesita un nombre." };
    }

    const decks = readAll();
    const now = Date.now();
    const index = id ? decks.findIndex(deck => deck.id === id) : -1;

    const deck = {
        id: index >= 0 ? id : newId(),
        name: cleanName,
        creatures: cleanCounts(creatures),
        utilities: cleanCounts(utilities),
        createdAt: index >= 0 ? decks[index].createdAt : now,
        updatedAt: now
    };

    if (index >= 0) {
        decks[index] = deck;
    } else {

        if (decks.length >= DECK_RULES.maxDecks) {
            return { success: false, message: `Solo puedes guardar ${DECK_RULES.maxDecks} mazos.` };
        }

        decks.push(deck);
    }

    if (!writeAll(decks)) {
        return { success: false, message: "No se pudo guardar en el navegador (¿almacenamiento lleno o bloqueado?)." };
    }

    return { success: true, deck, message: "Mazo guardado." };
}

export function deleteDeck(id) {

    const decks = readAll();
    const remaining = decks.filter(deck => deck.id !== id);

    if (remaining.length === decks.length) {
        return { success: false, message: "Ese mazo no existe." };
    }

    return writeAll(remaining)
        ? { success: true, message: "Mazo eliminado." }
        : { success: false, message: "No se pudo eliminar el mazo." };
}

export function duplicateDeck(id) {

    const original = getDeck(id);

    if (!original) {
        return { success: false, message: "Ese mazo no existe." };
    }

    return saveDeck({
        name: `${original.name} (copia)`,
        creatures: original.creatures,
        utilities: original.utilities
    });
}

// --------------------------------------------------
// Exportar / importar (JSON para compartir)
// --------------------------------------------------

export function exportDeck(deck) {

    return JSON.stringify({
        game: "DinoCardGame",
        version: FORMAT_VERSION,
        name: deck.name,
        creatures: deck.creatures,
        utilities: deck.utilities
    }, null, 2);
}

// Devuelve el mazo ya guardado (con id nuevo). Solo revisa la estructura;
// si trae cartas que no existen o reglas rotas, lo dirá validateDeck.
export function importDeck(text) {

    let data;

    try {
        data = JSON.parse(text);
    } catch {
        return { success: false, message: "El texto no es un JSON válido." };
    }

    if (!data || data.game !== "DinoCardGame" || !isCounts(data.creatures)) {
        return { success: false, message: "Ese JSON no es un mazo de DinoCardGame." };
    }

    if (Number(data.version) > FORMAT_VERSION) {
        return { success: false, message: "Ese mazo es de una versión más nueva del juego." };
    }

    return saveDeck({
        name: data.name || "Mazo importado",
        creatures: data.creatures,
        utilities: isCounts(data.utilities) ? data.utilities : {}
    });
}

// --------------------------------------------------
// Validación (se usa en el editor y debe repetirse en el servidor)
// --------------------------------------------------

export function validateDeck(deck, allCreatures, allUtilities = []) {

    // Problemas de cartas concretas: el editor los muestra como texto.
    const cardErrors = [];
    const creatureByName = new Map(allCreatures.map(c => [c.name, c]));
    const utilityByName = new Map(allUtilities.map(u => [u.name, u]));

    let creatureTotal = 0;
    let utilityTotal = 0;
    const byRarity = {};
    const producers = new Array(RESOURCE_NAMES.length).fill(false);

    for (const [name, count] of Object.entries(deck.creatures ?? {})) {

        const creature = creatureByName.get(name);

        if (!creature) {
            cardErrors.push(`La criatura "${name}" no existe.`);
            continue;
        }

        if (BANNED_CREATURES.has(name)) {
            cardErrors.push(`"${name}" no puede usarse en mazos.`);
            continue;
        }

        const limit = DECK_RULES.copiesByRarity[creature.rarity] ?? 1;

        if (count > limit) {
            cardErrors.push(`"${name}": máximo ${limit} copias (llevas ${count}).`);
        }

        creatureTotal += count;

        byRarity[creature.rarity] = (byRarity[creature.rarity] ?? 0) + count;

        RESOURCE_NAMES.forEach((_, i) => {
            if (Number(creature.production?.[i] ?? 0) > 0) {
                producers[i] = true;
            }
        });
    }

    for (const [name, count] of Object.entries(deck.utilities ?? {})) {

        if (!utilityByName.has(name)) {
            cardErrors.push(`La utilidad "${name}" no existe.`);
            continue;
        }

        if (BANNED_UTILITIES.has(name)) {
            cardErrors.push(`"${name}" no puede usarse en mazos.`);
            continue;
        }

        if (count > DECK_RULES.maxCopiesUtility) {
            cardErrors.push(`"${name}": máximo ${DECK_RULES.maxCopiesUtility} copias (llevas ${count}).`);
        }

        utilityTotal += count;
    }

    for (const [rarity, count] of Object.entries(byRarity)) {

        const limit = DECK_RULES.maxByRarity[rarity];

        if (limit !== undefined && count > limit) {
            cardErrors.push(`Máximo ${limit} criaturas ${RARITY_NAMES[rarity]} (llevas ${count}).`);
        }
    }

    if (utilityTotal > DECK_RULES.maxUtilities) {
        cardErrors.push(`Máximo ${DECK_RULES.maxUtilities} utilidades (llevas ${utilityTotal}).`);
    }

    // Todos los problemas (sirven para saber si el mazo es válido).
    const errors = [...cardErrors];

    const total = creatureTotal + utilityTotal;

    if (total < DECK_RULES.minCards) {
        errors.push(`Faltan cartas: mínimo ${DECK_RULES.minCards} (llevas ${total}).`);
    }

    if (total > DECK_RULES.maxCards) {
        errors.push(`Demasiadas cartas: máximo ${DECK_RULES.maxCards} (llevas ${total}).`);
    }

    // Índices (en el orden de creature.production) de los recursos sin productor.
    const missingResources = [];

    if (DECK_RULES.requireAllResources) {
        RESOURCE_NAMES.forEach((resource, i) => {
            if (!producers[i]) {
                missingResources.push(i);
                errors.push(`Ninguna criatura del mazo produce ${resource}.`);
            }
        });
    }

    return { valid: errors.length === 0, errors, cardErrors, missingResources, total };
}

// --------------------------------------------------
// Del mazo guardado a las cartas de la partida
// --------------------------------------------------

// Mismo resultado que buildDeck() en decks.js. Se baraja con shuffle(), que usa
// el random() con semilla, para que en online ambos clientes obtengan el mismo orden.
export function buildSavedDeck(deck, allCreatures, allUtilities = []) {

    const cards = [];

    for (const [name, count] of Object.entries(deck.creatures ?? {})) {

        const creature = allCreatures.find(c => c.name === name);

        for (let i = 0; creature && i < count; i++) {
            cards.push({ ...creature, production: [...creature.production] });
        }
    }

    for (const [name, count] of Object.entries(deck.utilities ?? {})) {

        const utility = allUtilities.find(u => u.name === name);

        for (let i = 0; utility && i < count; i++) {
            cards.push({ ...utility });   // cada copia lleva su propia duración
        }
    }

    shuffle(cards);

    return cards;
}