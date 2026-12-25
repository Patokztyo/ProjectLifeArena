// Limpia un mazo personalizado recibido de un cliente. El servidor no tiene el
// catálogo de cartas, así que solo revisa la forma y el tamaño.
// MIN_CARDS y MAX_CARDS deben coincidir con DECK_RULES de src/game/deckStore.js.
const MIN_CARDS = 40;
const MAX_CARDS = 60;
const MAX_NAME_LENGTH = 20;
const MAX_CARD_NAME_LENGTH = 60;
const MAX_DIFFERENT_CARDS = 80;
const MAX_COPIES = 3;

function cleanText(value, max) {
    return String(value ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, max);
}

// Devuelve { nombre: cantidad } limpio, o null si algo no es válido.
function cleanCounts(raw) {

    if (raw === undefined || raw === null) {
        return {};
    }

    if (typeof raw !== "object" || Array.isArray(raw)) {
        return null;
    }

    const entries = Object.entries(raw);

    if (entries.length > MAX_DIFFERENT_CARDS) {
        return null;
    }

    const clean = {};

    for (const [name, amount] of entries) {

        const key = cleanText(name, MAX_CARD_NAME_LENGTH);

        if (!key || key === "__proto__" || key in clean) {
            return null;
        }

        if (!Number.isInteger(amount) || amount < 1 || amount > MAX_COPIES) {
            return null;
        }

        clean[key] = amount;
    }

    return clean;
}

const sum = counts => Object.values(counts).reduce((total, amount) => total + amount, 0);

export function sanitizeCustomDeck(raw) {

    if (!raw || typeof raw !== "object") {
        return null;
    }

    const creatures = cleanCounts(raw.creatures);
    const utilities = cleanCounts(raw.utilities);

    if (!creatures || !utilities) {
        return null;
    }

    const total = sum(creatures) + sum(utilities);

    if (total < MIN_CARDS || total > MAX_CARDS) {
        return null;
    }

    return {
        name: cleanText(raw.name, MAX_NAME_LENGTH) || "Mazo",
        creatures,
        utilities
    };
}