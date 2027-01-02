import { DECK_IDS, DEFAULT_DECK } from "./deckIds.js";

// Gestor de salas: puro (sin red), para poder probarlo fácilmente.
// Una sala tiene un código de 4 caracteres y hasta 2 jugadores.

// Sin 0/O, 1/I/L para que el código sea fácil de leer y escribir.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 4;

// Una sala que nadie ocupa se borra pasado este tiempo.
export const WAITING_TTL_MS = 10 * 60 * 1000;

// Una partida en curso espera tanto tiempo a que alguien ocupe el asiento vacío.
export const RECONNECT_TTL_MS = 10 * 60 * 1000;

export function createRoomManager({ now = Date.now, random = Math.random } = {}) {

    const rooms = new Map();    // código -> sala
    const roomOf = new Map();   // id del jugador -> código

    function generateCode() {

        for (let attempt = 0; attempt < 200; attempt++) {

            let code = "";

            for (let i = 0; i < CODE_LENGTH; i++) {
                code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
            }

            if (!rooms.has(code)) {
                return code;
            }
        }

        return null;
    }

    function createRoom(playerId, name) {

        if (roomOf.has(playerId)) {
            return { ok: false, error: "ALREADY_IN_ROOM" };
        }

        const code = generateCode();

        if (!code) {
            return { ok: false, error: "SERVER_BUSY" };
        }

        const room = {
            code,
            status: "waiting",
            createdAt: now(),
            players: [{ id: playerId, name, deckId: DEFAULT_DECK }]
        };

        rooms.set(code, room);
        roomOf.set(playerId, code);

        return { ok: true, room };
    }

    // Un jugador elige su mazo (solo antes de empezar): uno prearmado (deckId)
    // o uno personalizado ya limpiado (customDeck).
    function setDeck(playerId, deckId, customDeck = null) {

        const code = roomOf.get(playerId);
        const room = code ? rooms.get(code) : null;
        const player = room?.players.find(other => other.id === playerId);

        if (!player) {
            return { ok: false, error: "NOT_FOUND" };
        }

        if (room.started) {
            return { ok: false, error: "ALREADY_STARTED" };
        }

        if (customDeck) {
            player.deckId = "custom";
            player.customDeck = customDeck;
            return { ok: true, room };
        }

        if (!DECK_IDS.includes(deckId)) {
            return { ok: false, error: "INVALID_DECK" };
        }

        player.deckId = deckId;
        player.customDeck = null;

        return { ok: true, room };
    }

    // El anfitrión (el que creó la sala) inicia la partida.
    function start(playerId) {

        const code = roomOf.get(playerId);
        const room = code ? rooms.get(code) : null;

        if (!room) {
            return { ok: false, error: "NOT_FOUND" };
        }

        if (room.players[0].id !== playerId) {
            return { ok: false, error: "NOT_HOST" };
        }

        if (room.started) {
            return { ok: false, error: "ALREADY_STARTED" };
        }

        if (room.players.length < 2) {
            return { ok: false, error: "NOT_READY" };
        }

        room.started = true;
        room.status = "playing";

        return { ok: true, room };
    }

    function joinRoom(playerId, rawCode, name) {

        if (roomOf.has(playerId)) {
            return { ok: false, error: "ALREADY_IN_ROOM" };
        }

        const code = String(rawCode ?? "").trim().toUpperCase();

        if (!/^[A-Z0-9]{4}$/.test(code)) {
            return { ok: false, error: "INVALID_CODE" };
        }

        const room = rooms.get(code);

        if (!room) {
            return { ok: false, error: "NOT_FOUND" };
        }

        // Partida en curso: solo se puede ocupar un asiento que quedó libre.
        if (room.started) {

            const seat = room.players.findIndex(player => player.id === null);

            if (seat === -1) {
                return { ok: false, error: "FULL" };
            }

            // El asiento conserva su nombre y su mazo: la partida es la misma.
            room.players[seat].id = playerId;
            roomOf.set(playerId, code);

            // Si queda otro asiento libre, la espera se cuenta desde ahora.
            room.vacantSince = room.players.some(player => player.id === null) ? now() : null;

            return { ok: true, room, seat, rejoined: true };
        }

        if (room.players.length >= 2) {
            return { ok: false, error: "FULL" };
        }

        room.players.push({ id: playerId, name, deckId: DEFAULT_DECK });
        room.status = "ready";
        roomOf.set(playerId, code);

        return { ok: true, room };
    }

    // Un jugador sale (o se desconecta). Devuelve null si no estaba en ninguna.
    //  - Invitado en el lobby: la sala sigue abierta esperando otro rival.
    //  - Partida en curso: su asiento queda libre para volver a entrar con el código
    //    (vacated: true). Con close: true la sala se cierra (fin de partida).
    //  - En cualquier otro caso la sala se cierra (closed: true).
    function leave(playerId, { close = false } = {}) {

        const code = roomOf.get(playerId);

        if (!code) {
            return null;
        }

        const room = rooms.get(code);
        roomOf.delete(playerId);

        if (!room) {
            return null;
        }

        const seat = room.players.findIndex(player => player.id === playerId);
        const isGuest = room.players.length === 2 && seat === 1;

        if (isGuest && !room.started) {

            room.players.pop();
            room.status = "waiting";
            room.createdAt = now();   // el tiempo de espera vuelve a empezar

            return { room, others: [room.players[0]], closed: false };
        }

        if (room.started && !close && seat !== -1) {

            room.players[seat].id = null;
            room.vacantSince = now();

            return {
                room,
                seat,
                others: room.players.filter(player => player.id !== null),
                closed: false,
                vacated: true
            };
        }

        const others = room.players.filter(player => player.id !== null && player.id !== playerId);

        for (const other of others) {
            roomOf.delete(other.id);
        }

        rooms.delete(code);

        return { room, others, closed: true };
    }

    // Borra las salas abandonadas: sin rival, o con un asiento libre demasiado tiempo.
    function sweep() {

        const expired = [];

        for (const room of rooms.values()) {

            const waitingTooLong =
                room.status === "waiting" && now() - room.createdAt > WAITING_TTL_MS;

            const vacantTooLong =
                room.started && room.vacantSince != null && now() - room.vacantSince > RECONNECT_TTL_MS;

            if (waitingTooLong || vacantTooLong) {

                expired.push(room);
                rooms.delete(room.code);

                for (const player of room.players) {
                    if (player.id) {
                        roomOf.delete(player.id);
                    }
                }
            }
        }

        return expired;
    }

    return {
        createRoom,
        joinRoom,
        start,
        setDeck,
        leave,
        sweep,
        getRoom: code => rooms.get(code) ?? null,
        codeOf: playerId => roomOf.get(playerId) ?? null,
        size: () => rooms.size
    };
}