// Sesión de una partida online. Lógica pura (sin red) para poder probarla.
// El servidor NO calcula la partida: decide la semilla y quién empieza,
// comprueba que cada acción llegue del jugador al que le toca y la reenvía.

const ZONES = ["battlefield", "productionZone"];

const isIndex = (value, max) => Number.isInteger(value) && value >= 0 && value < max;
const isZone = value => ZONES.includes(value);
const isPlace = place => Boolean(place) && isZone(place.zone) && isIndex(place.slot, 3);

// Forma válida de cada acción (lo demás se rechaza).
const VALIDATORS = {
    startTaming: a => isIndex(a.handIndex, 12),
    continueTaming: a => isIndex(a.tamingIndex, 2),
    placeTamed: a => isIndex(a.tamingIndex, 2) && isZone(a.zone) && isIndex(a.slotIndex, 3),
    placeFirst: a => isIndex(a.handIndex, 12) && isZone(a.zone) && isIndex(a.slotIndex, 3),
    placeTerrain: a => isIndex(a.handIndex, 12),
    activateUtility: a => isIndex(a.handIndex, 12) &&
        (a.target == null || (["own", "enemy"].includes(a.target.side) && isPlace(a.target))),
    craft: a => typeof a.itemName === "string" && a.itemName.length > 0 && a.itemName.length <= 60 &&
        (a.slotIndex == null || isIndex(a.slotIndex, 3)),
    sacrifice: a => isPlace(a.carrier) && isPlace(a.target),
    activate: a => isPlace(a.carrier),
    devour: a => a.handIndex === null || isIndex(a.handIndex, 12),
    search: a => Array.isArray(a.indexes) && a.indexes.length <= 2 &&
        a.indexes.every(i => Number.isInteger(i) && i >= 0 && i < 500),
    recover: a => Array.isArray(a.indexes) && a.indexes.length <= 3 &&
        a.indexes.every(i => Number.isInteger(i) && i >= 0 && i < 500),
    grind: a => ["wood", "stone", "hide"].includes(a.resource),
    grindSacrifice: a => Boolean(a.target) &&
        ["battlefield", "productionZone"].includes(a.target.zone) &&
        Number.isInteger(a.target.slot),
    move: a => isPlace(a.from) && isPlace(a.to),
    surrender: () => true,
    endTurn: () => true
};

// Tope de acciones guardadas por partida (evita que un cliente llene la memoria).
const MAX_LOG = 5000;

export function createGameSession(playerIds, random = Math.random, decks = playerIds.map(() => "procedural")) {

    const firstPlayerIndex = Math.floor(random() * 2);

    const session = {
        seed: Math.floor(random() * 2 ** 32),
        firstPlayerIndex,
        playerIds,
        decks,

        // Copia del control de turnos de setupGame.js (endPlayerTurn):
        // al terminar la ronda, quien acaba de jugar empieza la siguiente.
        current: firstPlayerIndex,
        roundFirst: firstPlayerIndex,

        loaded: new Set(),
        begun: false,

        loaded: new Set(),
        begun: false,

        log: [],                 // acciones aceptadas, en orden (para reconstruir la partida)
        resuming: new Set()      // jugadores que están volviendo y aún no terminan de cargar
    };

    // Un jugador terminó de cargar.
    //  true      -> ya pueden empezar los dos (inicio normal)
    //  "resumed" -> quien volvió terminó de cargar; la partida continúa
    function markLoaded(playerId) {

        if (!playerIds.includes(playerId)) {
            return false;
        }

        if (session.begun) {

            if (!session.resuming.has(playerId)) {
                return false;
            }

            session.resuming.delete(playerId);
            return "resumed";
        }

        session.loaded.add(playerId);

        if (session.loaded.size === playerIds.length) {
            session.begun = true;
            return true;
        }

        return false;
    }

    // Un jugador nuevo ocupa un asiento libre (reconexión).
    function replacePlayer(seat, newId) {

        session.loaded.delete(playerIds[seat]);
        playerIds[seat] = newId;

        // Hasta que termine de cargar no se aceptan acciones: las perdería.
        if (session.begun) {
            session.resuming.add(newId);
        }
    }

    // Valida una acción. Si es correcta, avanza el turno cuando corresponde.
    function acceptAction(playerId, message) {

        if (!session.begun) {
            return { ok: false, error: "NOT_STARTED" };
        }

        if (session.resuming.size > 0) {
            return { ok: false, error: "PAUSED" };
        }

        const index = playerIds.indexOf(playerId);

        if (index === -1 || index !== session.current) {
            return { ok: false, error: "NOT_YOUR_TURN" };
        }

        const action = message?.action;
        const validate = VALIDATORS[action?.type];

        if (!validate || !validate(action)) {
            return { ok: false, error: "INVALID_ACTION" };
        }

        if (session.log.length >= MAX_LOG) {
            return { ok: false, error: "LOG_FULL" };
        }

        if (action.type === "endTurn") {

            const next = (session.current + 1) % 2;

            if (next === session.roundFirst) {
                session.roundFirst = session.current;   // fin de ronda: repite el mismo jugador
            } else {
                session.current = next;
            }
        }

        // Solo se reenvía lo necesario (nada de campos extra).
        const hash = typeof message.hash === "string" ? message.hash.slice(0, 16) : null;
        const debug = message.debug && typeof message.debug === "object" ? message.debug : undefined;

        session.log.push({ action, hash });

        return { ok: true, relay: { action, hash, debug } };
    }

    const startPayload = playerId => ({
        seed: session.seed,
        firstPlayerIndex: session.firstPlayerIndex,
        decks: session.decks,
        youIndex: playerIds.indexOf(playerId)
    });

    return {
        session,
        markLoaded,
        acceptAction,
        replacePlayer,
        startPayload,
        // Para quien vuelve: lo mismo y, además, todo lo que ya ocurrió.
        resumePayload: playerId => ({ ...startPayload(playerId), log: session.log })
    };
}