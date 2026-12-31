import Phaser from "phaser";
import { getSocket, disconnectSocket, request } from "../network";
import { DECK_OPTIONS } from "../decks";
import { listDecks, validateDeck } from "../deckStore.js";
import { gameVersion } from "./menuScene.js";
import { loadCreatures } from "../creatures/loadCreatures.js";
import { loadUtilities } from "../utilities/loadUtilities.js";

const MAX_NAME_LENGTH = 12;
const CODE_LENGTH = 4;

const ERROR_MESSAGES = {
    INVALID_CODE: "El código debe tener 4 caracteres.",
    NOT_FOUND: "No existe ninguna sala con ese código.",
    FULL: "Esa sala ya está llena.",
    ALREADY_IN_ROOM: "Ya estás en una sala.",
    TOO_MANY: "Demasiados intentos fallidos. Espera un momento.",
    SERVER_BUSY: "El servidor está ocupado. Inténtalo en un momento.",
    TIMEOUT: "El servidor no respondió. Inténtalo de nuevo.",
    OFFLINE: "No hay conexión con el servidor.",
    NOT_HOST: "Solo el anfitrión puede iniciar la partida.",
    NOT_READY: "Necesitas un rival para empezar.",
    ALREADY_STARTED: "La partida ya empezó.",
    INVALID_DECK: "Ese mazo no está disponible."
};

export class OnlineScene extends Phaser.Scene {

    constructor() {
        super("OnlineScene");
    }

    create() {

        this.cameras.main.setBackgroundColor("#171923");

        // Se recuerda el nombre entre visitas a esta pantalla.
        this.name = this.registry.get("onlineName") ?? "";
        this.code = "";
        this.room = null;
        this.busy = false;
        this.connectFailed = false;
        this.cursorOn = true;
        this.view = null;
        this.activeField = null;     // "name" | "code" | null
        this.viewObjects = [];
        this.inputs = [];

        this.selectedSavedId = null;   // id del mazo guardado elegido en esta sala
        this.catalog = null;
        this.loadCatalog();

        this.add.text(800, 130, "MODO ONLINE", {
            fontSize: "48px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        // Mensajes (errores, avisos) y estado de la conexión: siempre visibles.
        this.message = this.add.text(800, 790, "", {
            fontSize: "16px",
            color: "#ff7777",
            align: "center",
            wordWrap: { width: 900 }
        }).setOrigin(0.5);

        this.statusText = this.add.text(800, 860, "", {
            fontSize: "14px"
        }).setOrigin(0.5);

        this.add.text(60, 880, gameVersion, {
            fontSize: "24px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        this.bindSocket();
        this.updateStatus();

        // Parpadeo tilín
        // this.time.addEvent({
        //     delay: 500,
        //     loop: true,
        //     callback: () => {
        //         this.cursorOn = !this.cursorOn;
        //         this.refreshInputs();
        //     }
        // });

        this.input.keyboard.addCapture("BACKSPACE");
        this.input.keyboard.on("keydown", this.handleKey, this);

        this.events.once("shutdown", () => this.cleanup());

        this.showView("main");
    }

    // ------------------------------------------------------------------
    // CONEXIÓN
    // ------------------------------------------------------------------

    bindSocket() {

        this.socket = getSocket();

        this.handlers = {

            // El servidor ya decidió semilla y quién empieza: a jugar.
            "game:start": (data) => {
                this.scene.start("GameScene", {
                    playerNames: data.playerNames,
                    online: {
                        socket: this.socket,
                        seed: data.seed,
                        firstPlayerIndex: data.firstPlayerIndex,
                        decks: data.decks,
                        myIndex: data.youIndex,
                        roomCode: data.roomCode,
                        log: data.log ?? []
                    }
                });
            },

            connect: () => {
                this.connectFailed = false;
                this.updateStatus();
            },

            connect_error: () => {
                this.connectFailed = true;
                this.updateStatus();
            },

            disconnect: () => {
                this.updateStatus();

                if (this.room) {
                    this.room = null;
                    this.showView("main");
                    this.setMessage("Se perdió la conexión con el servidor.");
                }
            },

            // Cambió quién está en la sala (entró o salió alguien).
            "room:lobby": (data) => {
                this.room = data;
                this.setMessage("");
                this.showView("lobby");
            },

            // Solo ocurre cuando el anfitrión cierra la sala.
            "room:opponentLeft": () => {
                this.room = null;
                this.showView("main");
                this.setMessage("El anfitrión cerró la sala.");
            },

            "room:expired": () => {
                this.room = null;
                this.showView("main");
                this.setMessage("La sala caducó porque nadie se unió a tiempo.");
            }
        };

        for (const [event, handler] of Object.entries(this.handlers)) {
            this.socket.on(event, handler);
        }
    }

    cleanup() {

        for (const [event, handler] of Object.entries(this.handlers)) {
            this.socket.off(event, handler);
        }

        this.input.keyboard.off("keydown", this.handleKey, this);
        this.input.keyboard.removeCapture("BACKSPACE");
    }

    updateStatus() {

        if (this.socket.connected) {
            this.statusText.setText("● Conectado").setColor("#7CFC90");
        } else if (this.connectFailed) {
            this.statusText.setText("● Desconectado").setColor("#ff7777");
        } else {
            this.statusText.setText("○ Conectando...").setColor("#facc15");
        }
    }

    setMessage(text, color = "#ff7777") {
        this.message.setText(text).setColor(color);
    }

    // ------------------------------------------------------------------
    // PANTALLAS
    // ------------------------------------------------------------------

    // Guarda un objeto de la pantalla actual para poder borrarlo al cambiar.
    track(object) {
        this.viewObjects.push(object);
        return object;
    }

    showView(view) {

        this.tweens.killAll();
        this.deckMenu = null;
        this.viewObjects.forEach(object => object.destroy());
        this.viewObjects = [];
        this.inputs = [];
        this.view = view;
        this.activeField = null;

        if (view === "main") this.buildMainView();
        if (view === "join") this.buildJoinView();
        if (view === "lobby") this.buildLobbyView();

        this.refreshInputs();
    }

    buildMainView() {

        this.activeField = "name";

        this.addLabel(800, 270, "TU NOMBRE");
        this.addInput(330, "name", "Jugador");

        this.addButton(470, "CREAR SALA", true, () => this.createRoom());
        this.addButton(545, "UNIRSE A UNA SALA", true, () => {
            this.setMessage("");
            this.showView("join");
        });
        this.addButton(620, "VOLVER", false, () => this.goToMenu());
    }

    buildJoinView() {

        this.activeField = "code";

        this.addLabel(800, 270, "CÓDIGO DE LA SALA");
        this.addInput(340, "code", "• • • •", { width: 300, fontSize: "44px" });

        this.track(this.add.text(800, 410, "Pídele el código a quien creó la sala.", {
            fontSize: "15px",
            color: "#94a3b8"
        }).setOrigin(0.5));

        this.addButton(500, "UNIRSE", true, () => this.joinRoom());
        this.addButton(575, "VOLVER", false, () => {
            this.setMessage("");
            this.showView("main");
        });
    }

    // Sala de espera: la ven el anfitrión (desde que crea la sala) y el invitado.
    buildLobbyView() {

        const room = this.room;
        const isHost = room.youIndex === 0;
        const hasRival = room.players.length === 2;

        this.addLabel(800, 215, "CÓDIGO DE LA SALA");

        this.track(this.add.text(800, 295, room.code, {
            fontSize: "96px",
            color: "#7CFC90",
            fontStyle: "bold"
        }).setOrigin(0.5));

        // Los dos jugadores: anfitrión arriba, rival abajo.
        [
            { y: 400, role: "ANFITRIÓN", player: room.players[0], index: 0 },
            { y: 460, role: "RIVAL", player: room.players[1], index: 1 }
        ].forEach(({ y, role, player, index }) => {

            this.track(this.add.rectangle(800, y, 520, 48, 0x252a38));

            this.track(this.add.text(556, y, role, {
                fontSize: "13px",
                color: "#94a3b8",
                fontStyle: "bold"
            }).setOrigin(0, 0.5));

            const label = player
                ? `${player.name}${index === room.youIndex ? "" : ""}`
                : "Esperando rival...";

            const text = this.track(this.add.text(690, y, label, {
                fontSize: "22px",
                color: player ? "#ffffff" : "#facc15",
                fontStyle: "bold"
            }).setOrigin(0, 0.5));

            // Cada jugador ve solo SU botón de mazo.
            if (player && index === room.youIndex) {
                this.addDeckSelector(1190, y, room);
            }

            if (!player) {
                this.tweens.add({
                    targets: text,
                    alpha: { from: 1, to: 0.3 },
                    duration: 800,
                    yoyo: true,
                    repeat: -1
                });
            }
        });

        if (isHost) {

            this.addButton(560, "INICIAR PARTIDA", true, () => this.startMatch(), hasRival);

            if (!hasRival) {
                this.track(this.add.text(800, 597, "2 jugadores necesarios", {
                    fontSize: "12px",
                    color: "#94a3b8"
                }).setOrigin(0.5));
            }

            this.addButton(635, "COPIAR CÓDIGO", false, () => this.copyCode());
            this.addButton(710, "SALIR DE LA SALA", false, () => this.leaveRoom());

        } else {

            const waiting = this.track(this.add.text(800, 560, "Esperando a que el anfitrión inicie la partida...", {
                fontSize: "18px",
                color: "#facc15"
            }).setOrigin(0.5));

            this.tweens.add({
                targets: waiting,
                alpha: { from: 1, to: 0.3 },
                duration: 800,
                yoyo: true,
                repeat: -1
            });

            this.addButton(650, "SALIR DE LA SALA", false, () => this.leaveRoom());
        }
    }

    // ------------------------------------------------------------------
    // ELEMENTOS REUTILIZABLES
    // ------------------------------------------------------------------

    addLabel(x, y, text) {
        return this.track(this.add.text(x, y, text, {
            fontSize: "14px",
            color: "#94a3b8",
            fontStyle: "bold"
        }).setOrigin(0.5));
    }

    // Campo de texto: field es la propiedad que edita (name o code).
    addInput(y, field, placeholder, { width = 500, fontSize = "24px" } = {}) {

        const box = this.track(this.add.rectangle(800, y, width, 64, 0x252a38));

        const text = this.track(this.add.text(800, y, "", {
            fontSize,
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5));

        this.inputs.push({ field, placeholder, box, text });
    }

    addButton(y, label, primary, onClick, enabled = true) {

        const button = this.track(this.add.rectangle(800, y, 340, 56, 0x343b4c));

        this.track(this.add.text(800, y, label, {
            fontSize: "20px",
            color: enabled ? "#ffffff" : "#64748b",
            fontStyle: "bold"
        }).setOrigin(0.5));

        // Un botón desactivado se ve pero no responde.
        if (!enabled) {
            return;
        }

        button.setInteractive({ useHandCursor: true });

        button.on("pointerover", () => button.setFillStyle(0x4a5368));
        button.on("pointerout", () => button.setFillStyle(0x343b4c));
        button.on("pointerdown", onClick);
    }

    refreshInputs() {

        for (const { field, placeholder, text } of this.inputs) {

            const value = this[field];
            const isActive = this.activeField === field;

            if (value === "" && !(isActive && this.cursorOn)) {
                text.setText(placeholder).setColor("#78839c");
                continue;
            }

            text.setText(value + (isActive && this.cursorOn ? "|" : "")).setColor("#ffffff");
        }
    }

    // ------------------------------------------------------------------
    // TECLADO
    // ------------------------------------------------------------------

    handleKey(event) {

        const field = this.activeField;

        if (!field) {
            return;
        }

        if (event.key === "Enter") {

            if (this.view === "join") {
                this.joinRoom();
            } else if (this.view === "main") {
                this.createRoom();
            }

            return;
        }

        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
            this.pasteIntoField(field);
            return;
        }

        if (event.key === "Backspace") {
            this[field] = this[field].slice(0, -1);
        }
        else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
            this.typeCharacter(field, event.key);
        }
        else {
            return;
        }

        this.cursorOn = true;
        this.setMessage("");
        this.refreshInputs();
    }

    typeCharacter(field, character) {

        if (field === "name" && this[field].length < MAX_NAME_LENGTH) {
            this.name += character;
        }

        if (field === "code") {

            const letter = character.toUpperCase();

            if (/^[A-Z0-9]$/.test(letter) && this.code.length < CODE_LENGTH) {
                this.code += letter;
            }
        }
    }

    async pasteIntoField(field) {

        try {

            const text = await navigator.clipboard.readText();

            for (const character of text) {
                this.typeCharacter(field, character);
            }

            this.refreshInputs();

        } catch {
            // Sin permiso para leer el portapapeles: se escribe a mano.
        }
    }

    // ------------------------------------------------------------------
    // ACCIONES
    // ------------------------------------------------------------------

    getName() {

        this.registry.set("onlineName", this.name);

        return this.name.trim() || "Jugador";
    }

    async createRoom() {

        if (this.busy) {
            return;
        }

        this.busy = true;
        this.setMessage("Creando sala...", "#cbd5e1");

        const result = await request(this.socket, "room:create", { name: this.getName() });

        this.busy = false;

        if (!this.sys.isActive()) {
            return;
        }

        if (!result.ok) {
            this.setMessage(ERROR_MESSAGES[result.error] ?? "No se pudo crear la sala.");
            return;
        }

        // El servidor enviará "room:lobby" con el estado completo.
        this.setMessage("");
        this.room = {
            code: result.code,
            youIndex: 0,
            deckId: DECK_OPTIONS[0].id,
            players: [{ name: this.getName() }]
        };
        this.showView("lobby");
    }

    async joinRoom() {

        if (this.busy) {
            return;
        }

        if (this.code.length !== CODE_LENGTH) {
            this.setMessage(ERROR_MESSAGES.INVALID_CODE);
            return;
        }

        this.busy = true;
        this.setMessage("Uniéndote a la sala...", "#cbd5e1");

        const result = await request(this.socket, "room:join", {
            code: this.code,
            name: this.getName()
        });

        this.busy = false;

        if (!this.sys.isActive()) {
            return;
        }

        // Si todo sale bien, el servidor avisa con "room:lobby" y esa
        // pantalla se encarga del resto.
        if (!result.ok) {
            this.setMessage(ERROR_MESSAGES[result.error] ?? "No se pudo unir a la sala.");
            return;
        }

        this.setMessage("");
    }

        // Catálogo para validar los mazos guardados (se carga una vez al abrir la escena).
    async loadCatalog() {

        try {
            const [creatures, utilities] = await Promise.all([loadCreatures(), loadUtilities()]);
            this.catalog = { creatures, utilities };
        } catch (error) {
            console.error("No se pudo cargar el catálogo:", error);
            this.catalog = { creatures: [], utilities: [] };
        }

        // Si ya estábamos en el lobby, se vuelve a dibujar con los mazos disponibles.
        if (this.sys.isActive() && this.view === "lobby" && this.room) {
            this.showView("lobby");
        }
    }

    // Solo los mazos guardados que cumplen todas las reglas.
    getSavedDecks() {

        if (!this.catalog) {
            return [];
        }

        return listDecks().filter(deck =>
            validateDeck(deck, this.catalog.creatures, this.catalog.utilities).valid
        );
    }

    // Prearmados + guardados válidos.
    getDeckOptions() {

        const presets = DECK_OPTIONS.map(deck => ({ id: deck.id, name: deck.name, saved: null }));

        const saved = this.getSavedDecks().map(deck => ({
            id: `saved:${deck.id}`,
            name: deck.name,
            saved: deck
        }));

        return [...presets, ...saved];
    }

    isOptionSelected(option, room) {
        return option.saved
            ? room.deckId === "custom" && this.selectedSavedId === option.saved.id
            : room.deckId === option.id;
    }

    shorten(text, max) {
        return text.length > max ? `${text.slice(0, max - 1)}…` : text;
    }

    // Botón para preseleccionar el mazo (solo el propio).
    addDeckSelector(x, y, room) {

        const current = room.deckId === "custom"
            ? { name: `★ ${room.deckName ?? "Mi mazo"}` }
            : DECK_OPTIONS.find(deck => deck.id === room.deckId) ?? DECK_OPTIONS[0];

        const button = this.track(this.add.rectangle(x, y, 240, 48, 0x343b4c)
            .setInteractive({ useHandCursor: true }));

        this.track(this.add.text(x, y, `${this.shorten(current.name, 20)} ▼`, {
            fontSize: "16px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5));

        button.on("pointerover", () => button.setFillStyle(0x4a5368));
        button.on("pointerout", () => button.setFillStyle(0x343b4c));
        button.on("pointerdown", () => this.toggleDeckMenu(x, y, room));
    }

    // Lista desplegable: mazos prearmados y, debajo, los guardados (★).
    toggleDeckMenu(x, y, room) {

        if (this.deckMenu) {
            this.deckMenu.destroy();
            this.deckMenu = null;
            return;
        }

        const menu = this.track(this.add.container(0, 0));
        this.deckMenu = menu;

        const options = this.getDeckOptions();

        options.forEach((option, index) => {

            const optionY = y + 46 + index * 38;
            const selected = this.isOptionSelected(option, room);

            const row = this.add.rectangle(x, optionY, 240, 34, selected ? 0x343b4c : 0x252a38)
                .setInteractive({ useHandCursor: true });

            const label = this.add.text(
                x, optionY,
                this.shorten(option.saved ? `★ ${option.name}` : option.name, 22),
                {
                    fontSize: "16px",
                    color: "#ffffff",
                    fontStyle: selected ? "bold" : "normal"
                }
            ).setOrigin(0.5);

            row.on("pointerdown", () => {
                this.deckMenu?.destroy();
                this.deckMenu = null;
                this.chooseDeck(option);
            });

            menu.add([row, label]);
        });

        if (!options.some(option => option.saved)) {

            menu.add(this.add.text(x, y + 46 + options.length * 38, "Sin mazos válidos guardados", {
                fontSize: "13px",
                color: "#94a3b8"
            }).setOrigin(0.5));
        }
    }

    // El servidor responde con "room:lobby" (con el mazo ya guardado).
    async chooseDeck(option) {

        if (!this.room || this.isOptionSelected(option, this.room)) {
            return;
        }

        const payload = option.saved
            ? {
                custom: {
                    name: option.saved.name,
                    creatures: option.saved.creatures,
                    utilities: option.saved.utilities
                }
            }
            : { deckId: option.id };

        // Se anota antes de enviar: "room:lobby" puede llegar antes que la respuesta.
        const previous = this.selectedSavedId;
        this.selectedSavedId = option.saved?.id ?? null;

        const result = await request(this.socket, "room:deck", payload);

        if (!this.sys.isActive() || result.ok) {
            return;
        }

        this.selectedSavedId = previous;
        this.setMessage(ERROR_MESSAGES[result.error] ?? "No se pudo cambiar el mazo.");
    }

    // El anfitrión inicia la partida. El servidor responde con "game:start".
    async startMatch() {

        if (this.busy || this.room?.players.length < 2) {
            return;
        }

        this.busy = true;

        const result = await request(this.socket, "room:start", {});

        this.busy = false;

        if (!this.sys.isActive()) {
            return;
        }

        if (!result.ok) {
            this.setMessage(ERROR_MESSAGES[result.error] ?? "No se pudo iniciar la partida.");
        }
    }

    leaveRoom() {

        this.socket.emit("room:leave");
        this.room = null;
        this.setMessage("");
        this.showView("main");
    }

    async copyCode() {

        try {
            await navigator.clipboard.writeText(this.room.code);
            this.setMessage("Código copiado.", "#7CFC90");
        } catch {
            this.setMessage("No se pudo copiar. Escríbelo a mano.", "#facc15");
        }
    }

    goToMenu() {

        // Cerrar la conexión también libera la sala en el servidor.
        disconnectSocket();
        this.scene.start("MenuScene");
    }
}