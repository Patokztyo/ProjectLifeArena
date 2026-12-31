// ---------------------------------------------------------
// COMPLEMENTOS DE COMBATE: contadores que una criatura lleva encima.
// Hoy: Adrenalina.
//
// Cada criatura guarda sus contadores en creature.counters:
//   adrenaline: al caer en combate por el golpe de otra criatura, le devuelve a
//               esa agresora daño igual a este valor (lo resuelve setupGame.js).
//
// NO son estados alterados: no los bloquean las inmunidades (hábitat, ID 67...)
// y no avanzan al terminar el combate. Se quedan en la carta hasta que una
// habilidad los sume o los reste, o hasta que la carta sale del tablero.
//
// Este archivo no importa nada del juego: solo cambia los datos de la carta
// y devuelve EVENTOS ({ type: "counter", ... }) que la interfaz puede animar.
// Para añadir otro contador, agrégalo a COUNTER_RULES (y su ícono en gameScene.js).
// ---------------------------------------------------------

export const COUNTER_RULES = {
    adrenaline: { label: "Adrenalina" },
    armor:      { label: "Armadura" }
};

export function getCounters(creature) {
    creature.counters ??= { adrenaline: 0, armor: 0 };
    return creature.counters;
}

// ---------- Consultas ----------

export const getCounter = (creature, counter) => creature?.counters?.[counter] ?? 0;
export const hasCounter = (creature, counter) => getCounter(creature, counter) > 0;

// ---------- Cambiar ----------

function counterEvent(action, counter, creature, owner, extra = {}) {
    return { type: "counter", action, counter, creature, playerId: owner?.id ?? null, ...extra };
}

// Suma (amount > 0) o resta (amount < 0). Nunca baja de 0.
// Devuelve un evento (amount con signo = lo que cambió de verdad) o null si no cambió nada.
export function changeCounter(creature, counter, amount, { owner = null, source = null } = {}) {

    if (!COUNTER_RULES[counter]) {
        console.warn(`Contador desconocido: ${counter}`);
        return null;
    }

    if (!creature || Number(creature.health) <= 0) {
        return null;
    }

    const value = Math.trunc(Number(amount));

    if (!Number.isFinite(value) || value === 0) {
        return null;
    }

    const counters = getCounters(creature);
    const before = counters[counter] ?? 0;
    const after = Math.max(0, before + value);

    if (after === before) {
        return null;
    }

    counters[counter] = after;

    return counterEvent(after > before ? "gain" : "lose", counter, creature, owner, {
        amount: after - before,
        total: after,
        source
    });
}

export const addCounter = (creature, counter, amount, options) =>
    changeCounter(creature, counter, Math.abs(Number(amount)), options);

export const removeCounter = (creature, counter, amount, options) =>
    changeCounter(creature, counter, -Math.abs(Number(amount)), options);

// ---------- Armadura ----------

// Un golpe contra una criatura: la Armadura absorbe primero (menos la parte "piercing",
// que la ignora). Gasta la Armadura y devuelve cuánto absorbió y cuánto pasa a la Salud.
// NO toca la Salud: quien la llama resta "toHealth".
export function absorbWithArmor(creature, damage, piercing = 0) {

    const total = Math.max(0, Math.trunc(Number(damage)) || 0);
    const ignored = Math.min(total, Math.max(0, Math.trunc(Number(piercing)) || 0));
    const armor = getCounter(creature, "armor");
    const absorbed = Math.min(armor, total - ignored);

    if (absorbed > 0) {
        creature.counters.armor = armor - absorbed;
    }

    return { absorbed, toHealth: total - absorbed };
}

// ---------- Salida del tablero ----------

// Lo que llevaba una carta justo antes de caer. Vive aparte de la carta (no es parte
// del estado de la partida) para que quien resuelve el combate pueda leerlo
// aunque la carta ya haya sido limpiada.
const lastCounters = new WeakMap();

// Al salir del tablero la carta queda limpia (se recuerda lo que llevaba).
export function clearCounters(creature) {

    if (creature.counters) {
        lastCounters.set(creature, { ...creature.counters });
    }

    creature.counters = null;
}

// Lo que llevaba la carta al caer (se entrega una sola vez), o null.
export function takeDeathCounters(creature) {

    const counters = lastCounters.get(creature) ?? null;
    lastCounters.delete(creature);

    return counters;
}