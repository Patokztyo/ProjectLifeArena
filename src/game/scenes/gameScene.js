import Phaser from "phaser";
import { RESOURCE_LIMITS, GASOLINE_LIMIT, hasEnoughResources } from "../resources.js";
import {
    gameStart, craftPlayerItem, endPlayerTurn, startTaming, continueTaming,
    placeTamedCreature, placeFirstCreature, calculatePlayerDamage, getCreatureProduction,
    effectiveAttack, effectiveHealth, checkSacrificeAlly, sacrificeAlly,
    checkActiveAbility, activeTemplateOf, calculateProduction,
    GRINDER_AMOUNT, GRINDER_HEALTH_COST, roundsUntilGasoline, cardsUntilLossDamage,
    combatLeader, surrender, transformTargets
} from "../setupGame.js";
import { hasAbilityTemplate, canBeDevoured, boostCreature, isAbilityExhausted } from "../abilities.js";
import { habitatImmunity } from "../statusEffects.js";
import { utilityNeedsTarget } from "../utilities/utilityLogic.js";
import { getDietFoodText, getFeedingCost, getToolAmmo } from "../taming.js";
import { applyAction, stateChecksum, stateSummary, locateCreature } from "../actions.js";
import { disconnectSocket, request } from "../network.js";

// Recursos que produce una carta, en el orden de creature.production.
const PRODUCTION_RESOURCES = [
    ["wood", "Madera"],
    ["stone", "Piedra"],
    ["hide", "Piel"],
    ["metal", "Metal"],
    ["polymer", "Polímero"],
    ["berry", "Bayas"],
    ["meat", "Carne"],
    ["egg", "Huevo"]
];

// Escala de los recursos producidos en una carta: hasta 4 caben bien;
// con 5 o más se encogen (mínimo la mitad, con los 8 recursos).
function productionScale(count) {
    return count <= 4 ? 1 : Math.max(0.5, 4 / count);
}

const GRINDER_OPTIONS = [["wood", "Madera"], ["stone", "Piedra"], ["hide", "Piel"]];

// Los tres carriles: el Campo de Batalla y la Zona de Producción comparten
// estas posiciones en X. La Zona de Producción mide 283 de ancho, así que con
// 100 las cartas caben sin tocar el panel (hasta ~110 como máximo).
const LANE_CENTER_X = 800;
const LANE_SPACING = 100;

// X de un carril, según su posición en pantalla (0, 1 o 2 de izquierda a derecha).
const laneX = displaySlot => LANE_CENTER_X + (displaySlot - 1) * LANE_SPACING;

// Espacio compartido de Terreno: al centro, desplazado a la derecha.
const TERRAIN_X = 1030;
const TERRAIN_Y = 450;

// Imagen y color de cada estado alterado.
const STATUS_VISUALS = {
    burn:   { image: "Quemadura",    label: "Quemadura", color: "#ff8a3d" },
    bleed:  { image: "Sangrado",     label: "Sangrado",  color: "#dc2626" },
    poison: { image: "Veneno",       label: "Veneno",    color: "#a3e635" },
    stun:   { image: "Aturdimiento", label: "Aturdido",  color: "#facc15" },
    freeze: { image: "Congelación",  label: "Congelado", color: "#7dd3fc" }
};

// Contadores (combatComplements.js): cada uno con su ícono y el valor encima.
const COUNTER_VISUALS = {
    adrenaline: { image: "Adrenalina", label: "Adrenalina", color: "#f9ea16" },
    armor:      { image: "Armadura",   label: "Armadura",   color: "#ffa600" }
};

// Dónde está la ilustración de cada tipo de utilidad y cómo se acomoda en la carta
//   cover:   cubre toda el área de la ilustración (recorta lo que sobre)
//   contain: se ve completa dentro del área, sobre su propio fondo
const UTILITY_ART = {
    Terreno:    { folder: "powers",      ext: "jpg", fit: "cover" },
    Evento:     { folder: "powers",      ext: "jpg", fit: "cover" },
    Consumible: { folder: "consumables", ext: "png", fit: "contain", background: "Fondo Consumible" }
};

// Clave de textura con prefijo, para que un nombre igual al de una criatura
// u objeto no choque con el suyo.
export const getUtilityImageKey = utility => `utility:${utility.name}`;

export const getUtilityImagePath = utility => {
    const art = UTILITY_ART[utility.type];
    return art ? `/assets/${art.folder}/${utility.name}.${art.ext}` : null;
};

export class GameScene extends Phaser.Scene {

    constructor() {
        super("GameScene");
    }

    init(data) {
        this.playerNames = data?.playerNames ?? this.playerNames ?? ["Jugador 1", "Jugador 2"];

        // null = partida local; si no, datos de la partida online.
        this.online = data?.online ?? null;

        // Mazos de la partida local: ids o listas de cartas (vacío = procedural).
        this.localDecks = data?.decks ?? [];

        this.remoteQueue = [];
        this.processingRemote = false;
        this.combatAnimating = false;
        this.desynced = false;

        this.rejoining = false;
        this.pauseScreen = null;
    };

    preload() {
        //Imágenes de Recursos
        this.load.image("Madera", "/assets/resources/Wood.png");
        this.load.image("Piedra", "/assets/resources/Stone.png");
        this.load.image("Piel", "/assets/resources/Hide.png");
        this.load.image("Metal", "/assets/resources/Metal.png");
        this.load.image("Polímero", "/assets/resources/Polymer.png");
        this.load.image("Bayas", "/assets/resources/Berry.png");
        this.load.image("Carne", "/assets/resources/Meat.png");
        this.load.image("Huevo", "/assets/resources/Egg.png");
        this.load.image("Omnívoro", "/assets/resources/Omnivorous.png");
        this.load.image("Dardo Tranquilizante", "/assets/resources/TranquilizerDart.png");
        this.load.image("Flecha Tranquilizante", "/assets/resources/TranquilizerArrow.png");
        this.load.image("Pico de Piedra", "/assets/tools/StonePick.png");
        this.load.image("Hacha de Piedra", "/assets/tools/StoneHatchet.png");
        this.load.image("Hoz de Piedra", "/assets/tools/StoneSickle.png");
        this.load.image("Garrote", "/assets/tools/WoodenClub.png");
        this.load.image("Lanza de Madera", "/assets/tools/Spear.png");
        this.load.image("Caña de Pescar", "/assets/tools/FishingRod.png");
        this.load.image("Arco", "/assets/tools/Bow.png");
        this.load.image("Pico de Metal", "/assets/tools/MetalPick.png");
        this.load.image("Hacha de Metal", "/assets/tools/MetalHatchet.png");
        this.load.image("Hoz de Metal", "/assets/tools/MetalSickle.png");
        this.load.image("Red de Caza", "/assets/tools/HuntNet.png");
        this.load.image("Lanza de Metal", "/assets/tools/Pike.png");
        this.load.image("Ballesta", "/assets/tools/Crossbow.png");
        this.load.image("Rifle Largo", "/assets/tools/LongneckRifle.png");
        this.load.image("Picana Eléctrica", "/assets/tools/ElectricProd.png");
        this.load.image("Espada", "/assets/tools/Sword.png");
        this.load.image("Lanza Compuesta", "/assets/tools/Lanza Compuesta.png");
        this.load.image("Motosierra", "/assets/tools/Chainsaw.png");
        this.load.image("Taladro", "/assets/tools/Mining_Drill.png");
        this.load.image("Salud", "/assets/attributes/Health.png");
        this.load.image("Ataque", "/assets/attributes/Damage.png");
        this.load.image("Dormir", "/assets/attributes/Torpor.png");
        this.load.image("Duración", "/assets/attributes/Duration.png");
        this.load.image("Combustible", "/assets/attributes/Gasoline.png");
        this.load.image("Adrenalina", "/assets/attributes/Adrenaline.png");
        this.load.image("Armadura", "/assets/attributes/Armor.png");
        this.load.image("Terrestre", "/assets/types/Terrestre.png");
        this.load.image("Aéreo", "/assets/types/Aéreo.png");
        this.load.image("Acuático", "/assets/types/Acuático.png");
        this.load.image("Jungla", "/assets/backgrounds/Rainforest.jpg");
        this.load.image("Fondo Carnívoro", "/assets/backgrounds/Plains.png");
        this.load.image("Pradera", "/assets/backgrounds/Meadow.jpg");
        this.load.image("Fondo Ovívoro", "/assets/backgrounds/Mountain.jpg");
        this.load.image("Fondo Herramienta", "/assets/backgrounds/WoodTable.jpg");
        this.load.image("Fondo Doma", "/assets/backgrounds/Experimental.jpg");
        this.load.image("Fondo Consumible", "/assets/backgrounds/Chemistry.jpeg");
        this.load.image("Tundra", "/assets/backgrounds/Tundra.jpg");
        this.load.image("Océano", "/assets/backgrounds/Océano.jpg");
        this.load.image("Pantano", "/assets/backgrounds/Pantano.jpg");
        this.load.image("Glaciar", "/assets/backgrounds/Glaciar.jpeg");
        this.load.image("Playa", "/assets/backgrounds/Playa.jpg");
        this.load.image("Río", "/assets/backgrounds/Río.jpg");
        this.load.image("Montaña", "/assets/backgrounds/Montaña.jpg");
        this.load.image("Desierto", "/assets/backgrounds/Desierto.jpg");
        this.load.image("Secuoyas", "/assets/backgrounds/Secuoyas.jpg");
        this.load.image("Book", "/assets/backgrounds/Book.png");
        this.load.image("Desconocido", "/assets/misc/Question.png");
        this.load.image("Botón Cerrar", "/assets/misc/CloseButton.png");
        this.load.image("Fabricación", "/assets/misc/Crafting.png");
        this.load.image("Reverso Carta", "/assets/misc/ReverseCard.png");
        this.load.image("Denegado", "/assets/misc/Denied.png");
        this.load.image("Calavera", "/assets/misc/Death.png");
        this.load.image("Flecha", "/assets/misc/Arrow.png");
        this.load.image("Combate", "/assets/misc/Combat.png");
        this.load.image("Picadora", "/assets/misc/Grinder.png");
        this.load.image("Aturdimiento", "/assets/statusEffects/Aturdimiento.png");
        this.load.image("Congelación", "/assets/statusEffects/Congelación.png");
        this.load.image("Quemadura", "/assets/statusEffects/Quemadura.png");
        this.load.image("Veneno", "/assets/statusEffects/Veneno.png");
        this.load.image("Sangrado", "/assets/statusEffects/Sangrado.png");
    }

    async create() {

        this.cameras.main.setBackgroundColor("#171923");

        try {

            // 1. Inicializar la partida mediante la lógica central.
            this.gameState = await gameStart(
                this.online
                    ? {
                        seed: this.online.seed,
                        firstPlayerIndex: this.online.firstPlayerIndex,
                        decks: this.online.decks
                    }
                    : { decks: this.localDecks }
            );

            this.gameState.players.forEach((player, index) => {
                player.name = this.playerNames[index];
            });

            // Reconexión: se reproduce en silencio todo lo que ya ocurrió.
            if (this.online?.log?.length) {
                this.replayLog(this.online.log);
            }

            // 2. Obtener referencias a los jugadores.
            this.player1 = this.gameState.players[0];
            this.player2 = this.gameState.players[1];

            // 3. Obtener los datos cargados.
            this.creatures = this.gameState.creatures;
            this.craftingItems = this.gameState.items;

            this.input.on("pointerdown", (pointer, currentlyOver) => {
                if (currentlyOver.length === 0) {
                    this.clearHandSelection();
                    this.cancelSacrificeMode();
                }
            });

            // 4. Registrar imágenes de criaturas.
            this.creatures.forEach(creature => {

                if (!this.textures.exists(creature.name)) {

                    const imagePath =
                        `/assets/creatures/${creature.name}.png`;

                    this.load.image(creature.name, imagePath);
                }
            });

            // 5. Registrar imágenes de objetos.
            this.craftingItems.forEach(item => {

                if (!this.textures.exists(item.name)) {

                    const imagePath =
                        `/assets/tools/${item.name}.png`;

                    this.load.image(item.name, imagePath);
                }
            });

            // 5b. Registrar imágenes de utilidades (Terreno, Evento, Consumible).
            this.utilities = this.gameState.utilities ?? [];

            this.utilities.forEach(utility => {

                const key = getUtilityImageKey(utility);
                const path = getUtilityImagePath(utility);

                if (path && !this.textures.exists(key)) {
                    this.load.image(key, path);
                }
            });

            // 6. Esperar a que terminen las cargas adicionales.
            if (this.load.list.size > 0) {

                await new Promise(resolve => {

                    this.load.once("complete", resolve);

                    this.load.start();
                });
            }

            // Un clic pequeño no se considera arrastre.
            this.input.dragDistanceThreshold = 6;

            // El clic derecho se usa para ampliar cartas.
            this.input.mouse?.disableContextMenu();

            // Clic en un lugar vacío: deseleccionar la carta.
            this.input.on("pointerdown", (pointer, currentlyOver) => {
                if (currentlyOver.length === 0) {
                    this.clearHandSelection();
                }
            });

            // 7. Dibujar el tablero desde la perspectiva del jugador activo.
            this.buildBoard();

            if (this.online) {
                this.startOnline();
            } else {
                this.showTurnCurtain();
            }

            console.log("Partida:", this.gameState);

        }
        catch (error) {

            console.error(
                "Error al inicializar la partida:",
                error
            );

        }
    }

    // --------------------------------------------------
    // MODO ONLINE
    // --------------------------------------------------

    // ¿Es mi turno? (en local siempre hay alguien jugando).
    isMyTurn() {
        return !this.online || this.gameState.currentPlayerIndex === this.online.myIndex;
    }

    // ¿Puedo hacer una acción ahora mismo?
    canActNow() {

        if (!this.online) {
            return true;
        }

        return this.online.begun &&
            !this.online.pause &&
            !this.combatAnimating &&
            !this.gameState.gameOver &&
            this.isMyTurn();
    }

    startOnline() {

        const socket = this.online.socket;

        this.online.begun = false;

        // Hasta que los dos terminen de cargar no se puede jugar.
        this.waitingOverlay = this.add.container(0, 0).setDepth(4500);
        this.waitingOverlay.add([
            this.add.rectangle(800, 450, 1600, 900, 0x0b0d14, 0.92).setInteractive(),
            this.add.text(800, 450, "Esperando al rival...", {
                fontSize: "32px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5)
        ]);

        this.onlineHandlers = {

            "game:begin": () => {
                this.online.begun = true;
                this.waitingOverlay?.destroy();
                this.waitingOverlay = null;
            },

            // Una acción del rival: se guarda y se aplica cuando no haya animaciones.
            "game:action": (message) => {
                this.remoteQueue.push(message);
                this.processRemoteQueue();
            },

            "game:rejected": ({ error }) => {
                console.error("El servidor rechazó una acción:", error);
                this.showFloatingMessage("El servidor rechazó la acción.", "#ff7777");
            },

            // Reconexión: el servidor reenvía la partida con su historial.
            "game:start": (data) => {
                this.scene.restart({
                    playerNames: data.playerNames,
                    online: {
                        socket,
                        seed: data.seed,
                        firstPlayerIndex: data.firstPlayerIndex,
                        decks: data.decks,
                        myIndex: data.youIndex,
                        roomCode: data.roomCode,
                        log: data.log ?? []
                    }
                });
            },

            // El rival se fue o se cayó: pausa y código para que vuelva (o entre otro).
            "game:opponentLeft": ({ code }) => {

                if (this.gameState.gameOver) {
                    return;
                }

                this.setPause({
                    kind: "opponentGone",
                    title: "Tu rival abandonó la partida o perdió la conexión",
                    text: "Tú o cualquier otra persona pueden ocupar su lugar con este código:\nONLINE → UNIRSE A UNA SALA.",
                    code
                });
            },

            "game:opponentRejoined": () => {

                if (this.online.pause?.kind === "opponentGone") {
                    this.setPause(null);
                    this.showFloatingMessage("¡Tu rival volvió a la partida!", "#7CFC90");
                }
            },

            // Solo ocurre cuando el rival cierra la sala (por ejemplo, al terminar la partida).
            "room:opponentLeft": () => {

                if (!this.gameState.gameOver) {
                    this.setPause({ kind: "closed", title: "Tu rival abandonó la partida." });
                }
            },

            "room:expired": () => this.setPause({
                kind: "closed",
                title: "La sala caducó",
                text: "Nadie ocupó el asiento a tiempo."
            }),

            // Mi propia conexión: se reintenta sola al volver.
            "disconnect": () => {

                if (this.gameState?.gameOver || this.online.leaving) {
                    return;
                }

                this.setPause({
                    kind: "lost",
                    title: "Se perdió la conexión con el servidor",
                    text: "Intentando reconectar...",
                    code: this.online.roomCode
                });
            },

            "connect": () => {

                if (this.online.pause?.kind === "lost") {
                    this.rejoin();
                }
            }
        };

        for (const [event, handler] of Object.entries(this.onlineHandlers)) {
            socket.on(event, handler);
        }

        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            for (const [event, handler] of Object.entries(this.onlineHandlers)) {
                socket.off(event, handler);
            }
        });

        // Ya está todo dibujado: avisar al servidor.
        socket.emit("game:loaded");
    }

    // TODA acción que cambia la partida pasa por aquí.
    // Se aplica en este equipo y, si es mía, se envía al rival.
    act(action, { remote = false, message = null } = {}) {

        const { ok, result } = applyAction(this.gameState, action);

        if (!this.online) {
            return result;
        }

        if (!ok) {

            if (remote) {
                this.reportDesync("La acción del rival no se pudo aplicar aquí.", message);
            }

            return result;
        }

        if (remote) {

            if (message?.hash && message.hash !== stateChecksum(this.gameState)) {
                this.reportDesync("El estado no coincide con el del rival.", message);
            }

        } else {

            const outgoing = { action, hash: stateChecksum(this.gameState) };

            // Solo en desarrollo: el resumen completo para comparar si hay desincronización.
            if (import.meta.env.DEV) {
                outgoing.debug = stateSummary(this.gameState);
            }

            this.online.socket.emit("game:action", outgoing);
        }

        return result;
    }

    // Aplica, en orden, lo que hizo el rival (espera si hay una animación en curso).
    processRemoteQueue() {

        if (!this.online || this.processingRemote) {
            return;
        }

        this.processingRemote = true;

        try {
            while (this.remoteQueue.length > 0 && !this.combatAnimating) {
                this.applyRemoteAction(this.remoteQueue.shift());
            }
        } finally {
            this.processingRemote = false;
        }
    }

    applyRemoteAction(message) {

        const action = message.action;

        // Estas dos tienen animación propia.
        if (action.type === "endTurn") {
            this.runEndTurn(message);
            return;
        }

        if (action.type === "surrender") {

            this.act(action, { remote: true, message });
            this.closeAllPopups();
            this.showVictoryScreen(this.gameState.winner);
            return;
        }

        if (action.type === "sacrifice") {
            this.runSacrifice(action, message);
            return;
        }

        if (action.type === "grindSacrifice") {
            this.runGrinderSacrifice(action, message);
            return;
        }

        if (action.type === "activate") {
            this.runActiveAbility(action, message);
            return;
        }

        if (action.type === "activateUtility") {
            this.activateUtility(action, message);
            return;
        }

        if (action.type === "placeTerrain") {

            const terrainSnapshot = this.captureCombatSnapshot();
            const result = this.act(action, { remote: true, message });

            if (result.success && this.hasTransformEvent(result)) {
                this.runTerrainPlacement(result, terrainSnapshot);
                return;
            }

            this.refreshBoardZones();
            this.refreshResourcesPanels();
            this.drawPlayer2Hand();
            this.showStatEvents(result.abilityEvents);
            return;
        }

        if (action.type === "grind") {

            const result = this.act(action, { remote: true, message });

            if (result.success) {
                this.showGrinderResult(result);
            }

            return;
        }

        if (action.type === "search") {

            const owner = this.gameState.currentPlayer;   // quien busca (el rival)
            const result = this.act(action, { remote: true, message });

            this.refreshDeckLabels();
            this.drawPlayer2Hand();
            this.refreshResourcesPanels();

            if (result.success && this.online) {
                this.showSearchReveal(owner, result.found);
            }

            return;
        }

        if (action.type === "recover") {

            this.act(action, { remote: true, message });

            this.refreshDeckLabels();
            this.refreshGraveyardLabels();

            return;
        }

        const snapshot = this.placementSwapsZones(action)
            ? this.captureCombatSnapshot()
            : null;

        const result = this.act(action, { remote: true, message });

        if (snapshot && result.success) {
            this.runPlacementSwap(result, snapshot);
            return;
        }

        this.refreshBoardZones();
        this.refreshResourcesPanels();
        this.drawPlayer2Hand();
        this.showStatEvents(result.abilityEvents);
    }

    reportDesync(text, message = null) {

        console.error("DESINCRONIZACIÓN:", text, {
            mine: stateSummary(this.gameState),
            theirs: message?.debug ?? "(el rival solo la envía en modo desarrollo)"
        });

        this.desynced = true;
        this.drawDesyncWarning();
    }

    drawDesyncWarning() {

        if (!this.desynced) {
            return;
        }

        this.desyncText?.destroy();

        this.desyncText = this.add.text(
            800, 6,
            "⚠ DESINCRONIZACIÓN: tu partida y la del rival ya no coinciden",
            {
                fontSize: "14px",
                color: "#ffffff",
                backgroundColor: "#b91c1c",
                padding: { x: 8, y: 3 }
            }
        ).setOrigin(0.5, 0).setDepth(6500);
    }

    // Reproduce las acciones ya ocurridas, sin animaciones ni envío por la red.
    replayLog(log) {

        let mismatch = false;

        for (const [index, entry] of log.entries()) {

            const { ok } = applyAction(this.gameState, entry.action);

            if (!ok) {
                console.error(`Reconexión: la acción ${index + 1} no se pudo aplicar.`, entry.action);
                this.desynced = true;
                break;
            }

            if (entry.hash && entry.hash !== stateChecksum(this.gameState) && !mismatch) {
                console.error(`Reconexión: el estado no coincide en la acción ${index + 1}.`);
                mismatch = true;
                this.desynced = true;
            }
        }

        // Datos que solo servían para animar turnos que ya pasaron.
        for (const player of this.gameState.players) {
            player.drawnThisTurn = [];
        }

        this.gameState.reveal = null;
    }

    // Pantalla que detiene la partida online.
    // pause = null | { kind: "opponentGone" | "lost" | "closed", title, text?, code? }
    setPause(pause) {
        this.online.pause = pause;
        this.drawPauseScreen();
    }

    drawPauseScreen() {

        this.pauseScreen?.destroy();
        this.pauseScreen = null;

        const pause = this.online?.pause;

        if (!pause || this.gameState?.gameOver) {
            return;
        }

        const screen = this.add.container(0, 0).setDepth(6000);
        this.pauseScreen = screen;

        screen.add(this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.88).setInteractive());

        screen.add(this.add.text(800, 210, pause.title, {
            fontSize: "34px",
            color: "#facc15",
            fontStyle: "bold",
            align: "center",
            wordWrap: { width: 1100 }
        }).setOrigin(0.5));

        if (pause.text) {
            screen.add(this.add.text(800, 275, pause.text, {
                fontSize: "18px",
                color: "#cbd5e1",
                align: "center",
                wordWrap: { width: 900 }
            }).setOrigin(0.5));
        }

        if (pause.code) {

            screen.add(this.add.text(800, 355, "CÓDIGO DE LA SALA", {
                fontSize: "14px",
                color: "#94a3b8",
                fontStyle: "bold"
            }).setOrigin(0.5));

            screen.add(this.add.text(800, 435, pause.code, {
                fontSize: "96px",
                color: "#7CFC90",
                fontStyle: "bold"
            }).setOrigin(0.5));
        }

        const feedback = this.add.text(800, 790, "", {
            fontSize: "14px",
            color: "#7CFC90"
        }).setOrigin(0.5);

        screen.add(feedback);

        const addButton = (y, label, action) => {

            const button = this.add.rectangle(800, y, 300, 50, 0x343b4c)
                .setStrokeStyle(2, 0x78839c)
                .setInteractive({ useHandCursor: true });

            const text = this.add.text(800, y, label, {
                fontSize: "18px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5);

            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));
            button.on("pointerdown", action);

            screen.add([button, text]);
        };

        let y = 560;

        if (pause.code) {

            addButton(y, "COPIAR CÓDIGO", async () => {

                try {
                    await navigator.clipboard.writeText(pause.code);
                    feedback.setText("Código copiado.").setColor("#7CFC90");
                } catch {
                    feedback.setText("No se pudo copiar. Escríbelo a mano.").setColor("#facc15");
                }
            });

            y += 70;
        }

        if (pause.kind === "lost") {

            addButton(y, "REINTENTAR", () => {

                if (this.online.socket.connected) {
                    this.rejoin();
                } else {
                    this.online.socket.connect();
                }
            });

            y += 70;
        }

        addButton(y, "MENÚ PRINCIPAL", () => this.leaveOnline());
    }

    // Vuelve a entrar a mi asiento con el código de la sala.
    async rejoin() {

        if (this.rejoining || !this.online?.roomCode) {
            return;
        }

        this.rejoining = true;

        const socket = this.online.socket;
        const name = this.playerNames[this.online.myIndex];

        try {

            for (let attempt = 0; attempt < 15; attempt++) {

                // Si se vuelve a caer, el siguiente "connect" lo intenta de nuevo.
                if (!this.sys.isActive() || !socket.connected) {
                    return;
                }

                const result = await request(socket, "room:join", { code: this.online.roomCode, name });

                // Si salió bien, el servidor envía "game:start" y la escena se reinicia.
                if (result.ok) {
                    return;
                }

                if (result.error !== "FULL" && result.error !== "TIMEOUT") {

                    this.setPause({
                        kind: "closed",
                        title: "No se pudo volver a la partida",
                        text: result.error === "NOT_FOUND"
                            ? "La sala ya no existe."
                            : "El servidor respondió: " + result.error
                    });

                    return;
                }

                // Mi asiento puede seguir ocupado unos segundos por la conexión anterior.
                await new Promise(resolve => setTimeout(resolve, 3000));
            }

            this.setPause({
                kind: "lost",
                title: "No se pudo reconectar",
                text: "Pulsa REINTENTAR o vuelve a entrar con el código desde el menú.",
                code: this.online.roomCode
            });

        } finally {
            this.rejoining = false;
        }
    }

    // Salir de la partida online y cerrar la sala.
    leaveOnline() {

        this.online.leaving = true;
        this.online.socket.emit("room:leave", { close: true });

        disconnectSocket();
        this.scene.start("MenuScene");
    }

    getPlayerName(player) {
        return player.name ?? `Jugador ${player.id}`;
    }

        // Reduce el tamaño de la fuente hasta que el texto quepa en maxWidth.
    fitText(text, maxWidth, minSize = 10) {

        let size = parseInt(text.style.fontSize, 10);

        while (text.width > maxWidth && size > minSize) {
            size--;
            text.setFontSize(size);
        }

        return text;
    }

    drawCreatureCard(creature, x, y) {
        const width = 215;
        const height = 300;

        const rarityFrameColors = {
            0: 0xffffff, // Común: blanco
            1: 0x60F048, // Poco común: verde
            2: 0x3BA1FF, // Raro: azul
            3: 0xa335ee, // Épico: morado
            4: 0xFFE200  // Legendario: naranja
        }

        const rarityFrameStrokeColors = {
            0: "#ffffff", // Común: blanco
            1: "#60F048", // Poco común: verde
            2: "#3BA1FF", // Raro: azul
            3: "#a335ee", // Épico: morado
            4: "#FFE200"  // Legendario: naranja
        }

        const rarityBackgroundColors = {
            0: 0xA3A3A3, // Común: blanco
            1: 0x5DCF48, // Poco común: verde
            2: 0x2677B5, // Raro: azul
            3: 0x701DAB, // Épico: morado
            4: 0xEDA413  // Legendario: naranja
        }

        const rarityFrameColor = rarityFrameColors[creature.rarity] ?? 0x78839c;
        const rarityFrameStrokeColor = rarityFrameStrokeColors[creature.rarity] ?? "78839c";
        const rarityBackgroundColor = rarityBackgroundColors[creature.rarity] ?? 0x252a38;

        // Marco de la carta.
        const frame = this.add.rectangle(
            x, y,
            width, height,
            rarityBackgroundColor
        ).setStrokeStyle(2, rarityFrameColor);

        // Nombre.
        const nameText = this.add.text(
            x, y - 133,
            creature.name,
            {
                fontSize: "22px",
                color: "#ffffff",
                fontStyle: "bold",
                align: "center",
                // stroke: "#000000",
                // strokeThickness: 1.5,
            }
        ).setOrigin(0.5);

        this.fitText(nameText, width - 16);

        const cardTypeText = this.add.text(
            x, y - 114,
            "Criatura - " + creature.family,
            {
                fontSize: "11px",
                color: "#ffffff",
                fontStyle: "bold",
                align: "center",
                // stroke: "#000000",
                // strokeThickness: 1,
                wordWrap: { width: width - 16 }
            }
        ).setOrigin(0.5);

        // Crear la imagen en el mismo lugar que tenía artBackground.
        const artImage = this.add.image(
            x, y - 55,
            creature.habitat
        );

        // Mantener la proporción y hacer que quepa dentro de 190 x 102.
        const artWidth = 190;
        const artHeight = 102;

        artImage.setDisplaySize(artWidth, artHeight);

        const creatureImage = this.add.image(
            x,
            y - 55,
            creature.name
        );

        const scale = Math.min(
            (artWidth - 10) / creatureImage.width,
            (artHeight - 10) / creatureImage.height
        );

        creatureImage.setScale(scale);

        // Borde por encima de la imagen, con el color de rareza.
        const artBorder = this.add.rectangle(
            x, y - 55,
            artWidth, artHeight,
            0x000000,
            0
        ).setStrokeStyle(1, rarityFrameColor);

        const propertiesBackground = this.add.rectangle(
            x, y + 66, 190, 140, 
            0x171923
        ).setStrokeStyle(1, rarityFrameColor);

        const statColor = (value, base) =>
            base == null || value === base ? "#ffffff" : value > base ? "#7CFC90" : "#ff7777";

        // healthText:  color: statColor(creature.health, creature.baseHealth)
        // attackText:  color: statColor(creature.attack, creature.baseAttack)

        const healthIcon = this.add.image(
            x - 80, y + 15, "Salud"
        ).setDisplaySize(30,30);

        const attackIcon = this.add.image(
            x + 55, y + 15, "Ataque"
        ).setDisplaySize(24,24);

        const stats = this.getCreatureDisplayStats(creature);

        const healthText = this.add.text(
            x - 55, y + 15,
            `${stats.health}`,
            {
                fontSize: "20px",
                color: statColor(stats.health, creature.baseHealth)
            }
        ).setOrigin(0.5);

        const attackText = this.add.text(
            x + 78, y + 15,
            `${stats.attack}`,
            {
                fontSize: "20px",
                color: statColor(stats.attack, creature.baseAttack)
            }
        ).setOrigin(0.5);

        //Mostrar imágen del tipo de dieta.
        let dietName = "";
        switch(creature.diet) {
            case 0:
                dietName = "Bayas";
                break;
            case 1:
                dietName = "Carne";
                break;
            case 2:
                dietName = "Omnívoro";
                break;
            case 3:
                dietName = "Huevo";
                break;
            default:
                dietName = "Desconocido";
                break;
        };

        const habitatBackground = this.add.rectangle(
            x + 60, y - 11, 70, 14, 
            0x171923
        ).setStrokeStyle(1, rarityFrameColor);

        const habitatText = this.add.text(
            x + 64, y - 11,
            creature.habitat,
            {
                fontSize: "6px",
                color: "#ffffff",
                align: "left",
            }
        ).setOrigin(0.5);

        // Inmunidad que da el hábitat. Sin inmunidad, ambos íconos quedan ocultos.
        const immuneStatus = habitatImmunity(creature.habitat);

        const immunityIcon = this.add.image(
            x + 86, y - 11,
            immuneStatus ? STATUS_VISUALS[immuneStatus].image : "Quemadura"
        ).setDisplaySize(11, 11).setVisible(Boolean(immuneStatus));

        const denyIcon = this.add.image(
            x + 90, y - 8, "Denegado"
        ).setDisplaySize(6, 6).setVisible(Boolean(immuneStatus));

        const dietIcon = this.add.image(
            x, y - 5, dietName
        ).setDisplaySize(30,30);

        const dietBackground = this.add.circle(
            x, y - 5,
            22, 0x171923
        ).setStrokeStyle(1, rarityFrameColor);

        const typeIcon = this.add.image(
            x - 32, y - 5, creature.type
        ).setDisplaySize(22,22);

        const typeBackground = this.add.circle(
            x - 32, y - 5,
            16, 0x171923
        ).setStrokeStyle(1, rarityFrameColor);

        const torporIcon = this.add.image(
            x + 32, y - 10, "Dormir"
        ).setDisplaySize(18,18);

        const torporBackground = this.add.circle(
            x + 32, y - 5,
            16, 0x171923
        ).setStrokeStyle(1, rarityFrameColor);

        const torporText = this.add.text(
            x + 32, y + 3,
            `${creature.torpor}`,
            {
                fontSize: "10px",
                color: "#ffffff"
            }
        ).setOrigin(0.5);

        // Habilidad.
        const ability = creature.abilityText?.trim()
            ? creature.abilityText
            : "Sin habilidad.";

        const abilityText = this.add.text(
            x, y + 68,
            ability,
            {
                fontSize: "10px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: width - 25 }
            }
        ).setOrigin(0.5);

        // Recursos que corresponden a cada posición de creature.production.
        // El orden debe coincidir con el arreglo creado en loadCreatures().
        const productionResources = [
            "Madera",
            "Piedra",
            "Piel",
            "Metal",
            "Polímero",
            "Bayas",
            "Carne",
            "Huevo"
        ];

        // Guardaremos aquí las imágenes y cantidades para agregarlas a la carta.
        const productionElements = [];

        // Producción que se muestra: la real (con bonos y Terreno), en verde si supera la base.
        const shownProduction = this.getCreatureDisplayProduction(creature);

        const producedResources = shownProduction
            .map((amount, index) => ({
                name: productionResources[index],
                amount,
                base: Number(creature.production?.[index] ?? 0)
            }))
            .filter(resource => resource.amount > 0);
        // Con 5 o más recursos distintos, todo se encoge para no salirse de la zona.
        const prodScale = productionScale(producedResources.length);

        // Espacio entre cada recurso mostrado.
        const itemSpacing = 42 * prodScale;

        // Calcular el punto inicial para que los recursos queden centrados.
        const startX = x - ((producedResources.length - 1) * itemSpacing) / 2;

        producedResources.forEach((resource, index) => {
            const resourceX = startX + index * itemSpacing;
            const resourceY = y + 120;

            const resourceImage = this.add.image(
                resourceX - 7 * prodScale,
                resourceY,
                resource.name
            ).setDisplaySize(24 * prodScale, 24 * prodScale);

            const resourceAmount = this.add.text(
                resourceX + 8 * prodScale,
                resourceY,
                String(resource.amount),
                {
                    fontSize: `${Math.round(14 * prodScale)}px`,
                    color: resource.amount > resource.base ? "#7CFC90" : "#ffffff",
                    fontStyle: "bold"
                }
            ).setOrigin(0, 0.5);

            productionElements.push(resourceImage, resourceAmount);
        });

        const statusElements = this.createStatusIcons(creature, x, y);

        // Agregar los elementos a una lista permite organizarlos después.
        const card = this.add.container(0, 0, [
            frame,
            nameText,
            cardTypeText,
            artImage,
            creatureImage,
            artBorder,
            propertiesBackground,
            healthIcon,
            healthText,
            attackIcon,
            attackText,
            habitatBackground,
            habitatText,
            immunityIcon,
            denyIcon,
            typeBackground,
            typeIcon,
            torporBackground,
            torporIcon,
            torporText,
            dietBackground,
            dietIcon,
            abilityText,
            ...productionElements,
            ...statusElements
        ]);

        card.attackText = attackText;
        card.healthText = healthText;
        // Ícono y número de la Armadura (para actualizarlos durante las animaciones).
        card.armorIcon = statusElements.find(e => e.counterKey === "armor" && e.type === "Image");
        card.armorText = statusElements.find(e => e.counterKey === "armor" && e.type === "Text");
        card.abilityLabel = abilityText;

        if (isAbilityExhausted(creature)) {
            this.addAbilityDeniedIcon(card);
        }

        if (creature.devoured) {
            // Bordes de la carta devorada asomando por detrás (abajo a la derecha).
            const edge = this.add.rectangle(x + 16, y + 16, width, height, 0x1e293b)
                .setStrokeStyle(4, 0xfacc15);
            card.addAt(edge, 0);
        }

        return card;
    }

    // Marca una habilidad ya consumida: ícono encima y texto atenuado.
    addAbilityDeniedIcon(card) {

        const label = card?.abilityLabel;

        if (!label?.active || card.abilityDenied) {
            return;
        }

        label.setAlpha(0.45);

        const icon = this.add.image(label.x, label.y, "Denegado")
            .setDisplaySize(56, 56)
            .setAlpha(0.9);

        card.add(icon);
        card.abilityDenied = icon;
    }

    drawItemCard(item, x, y) {
        const width = 215;
        const height = 300;

        // Color del marco según el tipo de objeto.
        const itemTypeFrameColors = {
            0: 0xffffff, // Común: blanco
            1: 0x60F048, // Poco común: verde
            2: 0x3BA1FF, // Raro: azul
            3: 0xa335ee, // Épico: morado
            4: 0xFFE200  // Legendario: naranja
        }

        const itemTypeBackgroundColor = {
            0: 0xA3A3A3, // Común: blanco
            1: 0x5DCF48, // Poco común: verde
            2: 0x2677B5, // Raro: azul
            3: 0x701DAB, // Épico: morado
            4: 0xEDA413  // Legendario: naranja
        }

        // Fondo de la ilustración según el tipo de objeto.
        const itemTypeBackgrounds = {
            0: "Fondo Herramienta",
            1: "Fondo Doma",
            2: null,
            3: "Fondo Consumible"
        };

        const frameColorKey = itemTypeFrameColors[item.rarity] ?? 0x78839c;
        const backgroundColorKey = itemTypeBackgroundColor[item.rarity] ?? 0x78839c;
        const backgroundKey = itemTypeBackgrounds[item.type];

        // Marco de la carta.
        const frame = this.add.rectangle(
            x, y,
            width, height,
            backgroundColorKey
        ).setStrokeStyle(2, frameColorKey);

        // Nombre del objeto.
        const nameText = this.add.text(
            x, y - 135,
            item.name,
            {
                fontSize: "20px",
                color: "#ffffff",
                fontStyle: "bold",
                align: "center",
                // stroke: "#000000",
                // strokeThickness: 1.5,
                wordWrap: { width: width - 16 }
            }
        ).setOrigin(0.5);

        // Nombre del tipo.
        const itemTypeNames = {
            0: "Herramienta",
            1: "Domesticación",
            2: "Munición",
            3: "Consumible"
        };

        const cardTypeText = this.add.text(
            x, y - 116,
            itemTypeNames[item.type] ?? "Objeto",
            {
                fontSize: "12px",
                color: "#ffffff",
                fontStyle: "bold",
                align: "center",
                // stroke: "#000000",
                // strokeThickness: 1,
                wordWrap: { width: width - 16 }
            }
        ).setOrigin(0.5);

        // Fondo de la ilustración, si ese tipo tiene uno asignado.
        const artWidth = 190;
        const artHeight = 102;

        let artImage = null;

        if (backgroundKey && this.textures.exists(backgroundKey)) {
            artImage = this.add.image(
                x, y - 55,
                backgroundKey
            ).setDisplaySize(artWidth, artHeight);
        }

        // Imagen del objeto.
        let itemImage = null;

        if (this.textures.exists(item.name)) {
            itemImage = this.add.image(
                x, y - 55,
                item.name
            );

            const scale = Math.min(
                (artWidth - 10) / itemImage.width,
                (artHeight - 10) / itemImage.height
            );

            itemImage.setScale(scale);
        } else {
            console.warn(`No se encontró la textura del objeto: ${item.name}`);
        }

        // Borde de la ilustración.
        const artBorder = this.add.rectangle(
            x, y - 55,
            artWidth, artHeight,
            0x000000,
            0
        ).setStrokeStyle(1, frameColorKey);

        // Panel de información.
        const propertiesBackground = this.add.rectangle(
            x, y + 66,
            190, 140,
            0x171923
        ).setStrokeStyle(1, frameColorKey);

        // Utilidad del objeto.
        const utility = item.utility?.trim()
            ? item.utility
            : "Sin utilidad";

        const utilityText = this.add.text(
            x, y + 65,
            utility,
            {
                fontSize: "11px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: width - 25 }
            }
        ).setOrigin(0.5);

        let attackIcon = null;
        let attackText = null;

        if (item.damage > 0) {
            const iconType = {
                0: "Ataque",
                1: "Dormir"
            };

            const iconSize = {
                0: 30,
                1: 26
            };

            const damageImageKey = iconType[item.type];
            const imageSizeKey = iconSize[item.type];

            attackIcon = this.add.image(
                x - 15, y + 115, damageImageKey
            ).setDisplaySize(imageSizeKey, imageSizeKey);

            attackText = this.add.text(
                x + 15, y + 115,
                `${item.damage}`,
                {
                    fontSize: "20px",
                    color: "#ffffff"
                }
            ).setOrigin(0.5);
        }
        else {
            attackIcon = this.add.image(
                x - 15, y + 115
            ).setDisplaySize(30, 30);

            attackText = this.add.text(
                x + 15, y + 115
            ).setOrigin(0.5);
        };
        
        // Recursos que corresponden a cada clave de item.production.
        const productionResources = {
            wood: "Madera",
            stone: "Piedra",
            hide: "Piel",
            metal: "Metal",
            polymer: "Polímero",
            berry: "Bayas",
            meat: "Carne",
            egg: "Huevo"
        };

        // Aquí guardaremos las imágenes y cantidades producidas.
        const productionElements = [];

        const producedResources = Object.entries(item.production ?? {})
            .map(([resource, amount]) => ({
                name: productionResources[resource],
                amount: Number(amount)
            }))
            .filter(resource =>
                resource.name &&
                Number.isFinite(resource.amount) &&
                resource.amount > 0
            );

        // Con 5 o más recursos distintos, todo se encoge para no salirse de la carta.
        const scale = productionScale(producedResources.length);

        // Espacio entre cada recurso mostrado.
        const itemSpacing = 42 * scale;

        // Calcular el punto inicial para centrar los recursos.
        const startX = x - ((producedResources.length - 1) * itemSpacing) / 2;

        producedResources.forEach((resource, index) => {
            const resourceX = startX + index * itemSpacing;
            const resourceY = y + 120;

            const resourceImage = this.add.image(
                resourceX - 7 * scale,
                resourceY,
                resource.name
            ).setDisplaySize(24 * scale, 24 * scale);

            const resourceAmount = this.add.text(
                resourceX + 8 * scale,
                resourceY,
                String(resource.amount),
                {
                    fontSize: `${Math.round(14 * scale)}px`,
                    color: "#ffffff",
                    fontStyle: "bold"
                }
            ).setOrigin(0, 0.5);

            productionElements.push(resourceImage, resourceAmount);
        });


        // Durabilidad restante (la que se reduce al comenzar cada turno).
        const maxDurability = Number(item.durability);

        const currentDurability = Number(
            item.remainingDurability ??
            item.currentDurability ??
            item.durability
        );

        const hasDurability =
            Number.isFinite(maxDurability) &&
            maxDurability > 0 &&
            Number.isFinite(currentDurability);

        const statsText = this.add.text(
            x, y + 22,
            hasDurability ? `${currentDurability} / ${maxDurability}` : "",
            {
                fontSize: "14px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: width - 20 }
            }
        ).setOrigin(0.5);

        const durabilityBar = hasDurability
            ? drawDurabilityBar(
                this,
                x - 90,
                y + 2,
                180,
                10,
                currentDurability,
                maxDurability
            )
            : null;
        return this.add.container(0, 0, [
            frame,
            nameText,
            cardTypeText,
            ...(artImage ? [artImage] : []),
            ...(itemImage ? [itemImage] : []),
            artBorder,
            propertiesBackground,
            utilityText,
            statsText,
            attackIcon,
            attackText,
            ...productionElements,
            ...(durabilityBar ? [durabilityBar] : [])
        ]);
    }

    drawUtilityCard(utility, x, y) {
        const width = 215;
        const height = 300;

        const frameColors = {
            0: 0xffffff, // Común
            1: 0x60F048, // Poco común
            2: 0x3BA1FF, // Raro
            3: 0xa335ee, // Épico
            4: 0xFFE200  // Legendario
        };

        const backgroundColors = {
            0: 0xA3A3A3,
            1: 0x5DCF48,
            2: 0x2677B5,
            3: 0x701DAB,
            4: 0xEDA413
        };

        const frameColor = frameColors[utility.rarity] ?? 0x78839c;
        const backgroundColor = backgroundColors[utility.rarity] ?? 0x78839c;
        const art = UTILITY_ART[utility.type] ?? { fit: "contain" };

        // Marco de la carta.
        const frame = this.add.rectangle(
            x, y, width, height, backgroundColor
        ).setStrokeStyle(2, frameColor);

        // Nombre: una sola línea; si es largo, se reduce la letra.
        const nameText = this.add.text(x, y - 135, utility.name, {
            fontSize: "20px",
            color: "#ffffff",
            fontStyle: "bold",
            align: "center",
            // stroke: "#000000",
            // strokeThickness: 1.5,
        }).setOrigin(0.5);

        this.fitText?.(nameText, width - 16);

        const cardTypeText = this.add.text(x, y - 116, utility.type ?? "Utilidad", {
            fontSize: "12px",
            color: "#ffffff",
            fontStyle: "bold",
            align: "center",
            // stroke: "#000000",
            // strokeThickness: 1,
        }).setOrigin(0.5);

        // ---------------- Ilustración ----------------
        const artWidth = 190;
        const artHeight = 102;

        // Base oscura: si falta la imagen, el área no queda transparente.
        const artBase = this.add.rectangle(x, y - 55, artWidth, artHeight, 0x171923);

        // Fondo propio del tipo (Consumible).
        const artBackground = art.background && this.textures.exists(art.background)
            ? this.add.image(x, y - 55, art.background).setDisplaySize(artWidth, artHeight)
            : null;

        const imageKey = getUtilityImageKey(utility);
        const hasImage = this.textures.exists(imageKey);

        if (!hasImage) {
            console.warn(`No se encontró la imagen de la utilidad: ${utility.name}`);
        }

        const utilityImage = this.add.image(x, y - 55, hasImage ? imageKey : "Desconocido");

        if (hasImage && art.fit === "cover") {

            // Cubre toda el área y recorta lo que sobre, centrado.
            const scale = Math.max(
                artWidth / utilityImage.width,
                artHeight / utilityImage.height
            );

            utilityImage
                .setScale(scale)
                .setCrop(
                    (utilityImage.width - artWidth / scale) / 2,
                    (utilityImage.height - artHeight / scale) / 2,
                    artWidth / scale,
                    artHeight / scale
                );

        } else {

            // Completa, dentro del área.
            const scale = Math.min(
                (artWidth - 10) / utilityImage.width,
                (artHeight - 10) / utilityImage.height
            );

            utilityImage.setScale(scale);
        }

        // Borde por encima de la imagen.
        const artBorder = this.add.rectangle(
            x, y - 55, artWidth, artHeight, 0x000000, 0
        ).setStrokeStyle(1, frameColor);

        // ---------------- Panel de información ----------------
        const propertiesBackground = this.add.rectangle(
            x, y + 66, 190, 140, 0x171923
        ).setStrokeStyle(1, frameColor);

        const effect = utility.effect?.trim() ? utility.effect : "Sin efecto";

        const effectText = this.add.text(x, y + 65, effect, {
            fontSize: "11px",
            color: "#ffffff",
            align: "center",
            wordWrap: { width: width - 25 }
        }).setOrigin(0.5);

        // Costo: a la derecha, en la misma fila que la Duración.
        const cost = Number(utility.cost) || 0;

        const costElements = [
            this.add.image(x - 80, y + 15, "Combustible").setDisplaySize(26, 26),
            this.add.text(x - 58, y + 15, `${cost}`, {
                fontSize: "20px",
                color: "#ffffff"
            }).setOrigin(0.5)
        ];

        // Duración (solo los Terrenos): rondas restantes de ESTA copia.
        const duration = Number(utility.duration);
        const remaining = Number(utility.actualDuration ?? utility.duration);

        const hasDuration =
            utility.duration != null &&
            Number.isFinite(duration) && duration > 0 &&
            Number.isFinite(remaining);

        const durationElements = [];

        const statColor = (value, base) =>
            base == null || value === base ? "#ffffff" : value > base ? "#7CFC90" : "#ff7777";

        if (hasDuration) {
            durationElements.push(
                this.add.image(x + 58, y + 15, "Duración"
                ).setDisplaySize(22, 22)
            );

            durationElements.push(
                this.add.text(x + 78, y + 15, `${remaining}`, {
                    fontSize: "20px",
                    color: statColor(remaining, duration)
                }).setOrigin(0.5)
            );

            // const bar = drawDurabilityBar(this, x - 90, y + 2, 180, 10, remaining, duration);

            // if (bar) {
            //     durationElements.push(bar);
            // }
        }

        return this.add.container(0, 0, [
            frame,
            nameText,
            cardTypeText,
            artBase,
            ...(artBackground ? [artBackground] : []),
            utilityImage,
            artBorder,
            propertiesBackground,
            effectText,
            ...durationElements,
            ...costElements
        ]);
    }

    // Carta de la mano o del mazo: criatura o utilidad.
    drawAnyCard(card, x, y) {
        return card.isUtility
            ? this.drawUtilityCard(card, x, y)
            : this.drawCreatureCard(card, x, y);
    }

    drawPlayerZonePanel(player, x, y, width, height, label, cards, cardType, visualKey, maxSlots, fixedSlots = false, offsetX = 0) {

        if (player[visualKey]) {
            player[visualKey].destroy();
        }

        const panel = this.add.container(0, 0);
        player[visualKey] = panel;

        const background = this.add.rectangle(
            x, y, width, height, 0x252a38
        ).setStrokeStyle(1, 0x78839c);

        panel.add(background);

        const title = this.add.text(
            x, y - height / 2 + 15,
            label,
            {
                fontSize: "12px",
                color: "#ffffff",
                align: "center",
                fontStyle: "bold",
                wordWrap: { width: width - 15 }
            }
        ).setOrigin(0.5);

        panel.add(title);

        const cardScale = 0.28;
        const cardSpacing = fixedSlots ? LANE_SPACING : (maxSlots === 3 ? 78 : 65);
        const isPlayer2 = player === this.player2;

        // Posición X de una carta según su índice.
        const slotX = (index, total) => {

            if (!fixedSlots) {
                // Compacto: centradas según cuántas hay (con desplazamiento opcional).
                return x + offsetX + (index - (total - 1) / 2) * cardSpacing;
            }

            // Fijo: el rival se ve en espejo, igual que su Campo de Batalla.
            const displaySlot = isPlayer2 ? maxSlots - 1 - index : index;
            return x + (displaySlot - (maxSlots - 1) / 2) * cardSpacing;
        };

        // Marcos de los espacios (solo en zonas de espacios fijos).
        if (fixedSlots || visualKey === "tamingSlotVisual") {
            for (let i = 0; i < maxSlots; i++) {
                panel.add(
                    this.add.rectangle(slotX(i, maxSlots), y + 13, 62, 86, 0x343b4c, 0.35)
                        .setStrokeStyle(1, 0x78839c, 0.5)
                );
            }
        }

        if (!cards || cards.length === 0) {
            return panel;
        }

        cards.forEach((card, index) => {

            // Espacio vacío.
            if (!card) {
                return;
            }

            const cardX = slotX(index, cards.length);
            const cardY = y + 13;

            const cardContainer = cardType === "creature"
                ? this.drawCreatureCard(card, 0, 0)
                : this.drawItemCard(card, 0, 0);

            cardContainer
                .setScale(cardScale)
                .setPosition(cardX, cardY);

            if (cardType === "creature") {
                cardContainer.creatureRef = card;
            } else {
                cardContainer.itemRef = card;
            }

            this.enableCardPreview(cardContainer, card, cardType);

            if (isPlayer2) {
                cardContainer.setRotation(Phaser.Math.DegToRad(180));
            }

            panel.add(cardContainer);
        });

        return panel;
    }

    refreshBoardZones() {

        // Jugador 1.
        this.drawPlayerZonePanel(
            this.player1, 800, 635, 283, 130,
            "ZONA DE PRODUCCIÓN", this.player1.productionZone,
            "creature", "productionZoneVisual", 3, true
        );

        this.drawPlayerZonePanel(
            this.player1,
            450, 635, 283, 130,
            "CINTURÓN DE HERRAMIENTAS",
            this.player1.toolbelt,
            "item",
            "toolbeltVisual",
            3
        );

        // Jugador 1 (herramienta a la izquierda).
        this.drawPlayerZonePanel(
            this.player1,
            1150, 635, 283, 130,
            "ESPACIO DE DOMESTICACIÓN",
            this.player1.tamingSlot ? [this.player1.tamingSlot] : [],
            "item",
            "tamingSlotVisual",
            1,
            false,
            -80
        );

        // Jugador 2.
        this.drawPlayerZonePanel(
            this.player2, 800, 265, 283, 130,
            "ZONA DE PRODUCCIÓN", this.player2.productionZone,
            "creature", "productionZoneVisual", 3, true
        );

        // Jugador 2 (en espejo: herramienta a la derecha).
        this.drawPlayerZonePanel(
            this.player2,
            450, 265, 283, 130,
            "ESPACIO DE DOMESTICACIÓN",
            this.player2.tamingSlot ? [this.player2.tamingSlot] : [],
            "item",
            "tamingSlotVisual",
            1,
            false,
            80
        );

        this.drawPlayerZonePanel(
            this.player2,
            1150, 265, 283, 130,
            "CINTURÓN DE HERRAMIENTAS",
            this.player2.toolbelt,
            "item",
            "toolbeltVisual",
            3
        );

        // Campo de batalla.
        this.drawCreatureSlots(this.player2, 650, 390);
        this.drawCreatureSlots(this.player1, 650, 510);

        // Botón para fabricar otra vez la última herramienta de domesticación.
        this.drawRecraftTamingButton();

        // Criaturas en proceso de domesticación.
        this.drawTamingTarget(this.player1, 1360, 650);
        this.drawTamingTarget(this.player2, 240, 250);

        // Daño de respuesta de cada jugador (cambia al fabricar o romperse herramientas).
        this.player1DamageText?.setText(calculatePlayerDamage(this.player1));
        this.player2DamageText?.setText(calculatePlayerDamage(this.player2));

        this.drawFreeCardReminder();
        this.drawActiveAbilityMarkers();

        this.drawTerrainSlot();
        this.refreshGraveyards();
    }

    // Espacio compartido de Terreno. La carta se ve girada hacia quien la colocó.
    drawTerrainSlot() {

        this.terrainVisual?.destroy();

        const container = this.add.container(0, 0);
        this.terrainVisual = container;

        container.add([
            this.add.rectangle(TERRAIN_X, TERRAIN_Y, 62, 86, 0x343b4c, 0.35)
                .setStrokeStyle(1, 0x78839c, 0.5),
            this.add.text(TERRAIN_X, TERRAIN_Y - 56, "TERRENO", {
                fontSize: "11px",
                color: "#cbd5e1",
                fontStyle: "bold"
            }).setOrigin(0.5)
        ]);

        const terrain = this.gameState.terrain;

        if (!terrain) {
            return container;
        }

        const card = this.drawUtilityCard(terrain.card, 0, 0)
            .setScale(0.28)
            .setPosition(TERRAIN_X, TERRAIN_Y);

        // Si lo puso el rival (desde mi perspectiva), se ve girado.
        if (terrain.owner === this.player2) {
            card.setRotation(Phaser.Math.DegToRad(180));
        }

        // Clic derecho: vista ampliada.
        card.setSize(215, 300);
        card.setInteractive();
        card.on("pointerdown", (pointer) => {
            if (pointer.rightButtonDown()) {
                this.showCardPreview(terrain.card, "creature");
            }
        });

        container.add(card);

        return container;
    }

    // Pilas y contadores de los Cementerios (cambian al reemplazar un Terreno).
    refreshGraveyards() {

        this.updateCardContainers();

        for (const player of [this.player1, this.player2]) {
            player.graveyardLabel?.setText(`CEMENTERIO\n${player.graveyard.length}`);
            this.refreshLossCounter(player);
        }
    }

    // Contador de la calavera: cartas que faltan para el siguiente daño por Cementerio.
    refreshLossCounter(player, graveyardCount = player.graveyard.length) {

        const text = player === this.player1 ? this.player1CardLoses : this.player2CardLoses;

        text?.setText(cardsUntilLossDamage(player, graveyardCount));
    }

    // Criaturas en proceso de domesticación: dentro del Espacio de Domesticación,
    // junto a la herramienta (el rival, en espejo).
    drawTamingTarget(player) {

        if (player.tamingTargetVisual) {
            player.tamingTargetVisual.destroy();
        }

        // Si la carta seleccionada estaba en domesticación, se va a redibujar.
        if (
            player === this.player1 &&
            this.selectedHandCard?.source === "taming"
        ) {
            this.selectedHandCard = null;
            this.updateDropZoneHighlights(false);
        }

        const container = this.add.container(0, 0).setDepth(8);
        player.tamingTargetVisual = container;

        const isPlayer2 = player === this.player2;
        const spacing = 80;
        const baseX = isPlayer2 ? 450 : 1150;   // centro del panel
        const y = isPlayer2 ? 278 : 648;
        const canPlay = this.gameState.currentPlayer === this.player1;

        const slotX = index => isPlayer2 ? baseX - index * spacing : baseX + index * spacing;

        // Marcos de los espacios (también los vacíos).
        const slots = Math.max(2, player.tamingTargets.length);

        for (let i = 0; i < slots; i++) {
            container.add(
                this.add.rectangle(slotX(i), y, 62, 86, 0x343b4c, 0.35)
                    .setStrokeStyle(1, 0x78839c, 0.5)
            );
        }

        player.tamingTargets.forEach((creature, index) => {

            if (!creature) {
                return;
            }

            const cardX = slotX(index);

            const card = this.drawCreatureCard(creature, 0, 0);

            card.setScale(0.28).setPosition(cardX, y);

            if (isPlayer2) {
                card.setRotation(Phaser.Math.DegToRad(180));
            }

            const progress = creature.torporProgress ?? 0;

            let status;
            let statusColor = "#facc15";

            if (creature.isTamed) {
                status = "¡DOMADO!\nColócalo";
                statusColor = "#7CFC90";
            } else if (creature.isAsleep) {
                status = `DORMIDO\nNecesita ${getFeedingCost(creature)} de ${getDietFoodText(creature)}`;
            } else {
                status = `DURMIENDO\n${progress}/${creature.torpor}`;
            }

            container.add(card);

            // El estado va sobre la zona de información de la carta.
            if (isPlayer2) {

                // La carta está girada: el texto va aparte para que se lea derecho.
                container.add(
                    this.add.text(cardX, y - 17, status, {
                        fontSize: "8px",
                        color: statusColor,
                        fontStyle: "bold",
                        align: "center",
                        backgroundColor: "#171923",
                        padding: { x: 2, y: 2 },
                        wordWrap: { width: 56 }
                    }).setOrigin(0.5)
                );

                this.enableCardPreview(card, creature, "creature");
                return;
            }

            // Dentro de la carta, para que suba y crezca con ella al pasar el mouse.
            card.add(
                this.add.text(0, 62, status, {
                    fontSize: "28px",
                    color: statusColor,
                    fontStyle: "bold",
                    align: "center",
                    backgroundColor: "#171923",
                    padding: { x: 6, y: 4 },
                    wordWrap: { width: 190 }
                }).setOrigin(0.5)
            );

            // Se pueden arrastrar o seleccionar como las de la mano.
            card.home = { x: cardX, y, rotation: 0, scale: 0.28 };
            card.source = "taming";
            card.creature = creature;

            this.makeHandCardInteractive(card, canPlay);
        });

        return container;
    }
    
    drawResourcesPanel(player, x, y, playerName) {

        // Eliminar el panel anterior si necesitamos actualizarlo.
        if (player.resourcesPanel) {
            player.resourcesPanel.destroy();
        }

        const panel = this.add.container(0, 0);
        player.resourcesPanel = panel;

        // Fondo del panel.
        const background = this.add.rectangle(
            x, y,
            260, 200,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        panel.add(background);

        // Título.
        const title = this.add.text(
            x, y - 82,
            `${playerName} — RECURSOS`,
            {
                fontSize: "16px",
                color: "#ffffff",
                fontStyle: "bold"
            }
        ).setOrigin(0.5);

        panel.add(title);

        // Nombre legible y textura de cada recurso.
        const resourceNames = {
            wood: "Madera",
            stone: "Piedra",
            hide: "Piel",
            metal: "Metal",
            polymer: "Polímero",
            berry: "Bayas",
            meat: "Carne",
            egg: "Huevo",
            tranquilizerArrow: "Flecha Tranquilizante",
            tranquilizerDart: "Dardo Tranquilizante"
        };

        const keys = Object.keys(resourceNames);

        // player.production solo se actualiza al entregar recursos, así que
        // se recalcula aquí para reflejar el tablero y el cinturón actuales.
        const production = calculateProduction(player);

        keys.forEach((key, index) => {

            const column = Math.floor(index / 5);
            const row = index % 5;

            const resourceX = column === 0 ? x - 55 : x + 65;
            const resourceY = y - 45 + row * 30;

            const image = this.add.image(
                resourceX - 30,
                resourceY,
                resourceNames[key]
            ).setDisplaySize(24, 24);

            const amount = player.resources[key] ?? 0;
            const limit = RESOURCE_LIMITS[key] ?? 0;

            const amountText = this.add.text(
                resourceX - 12,
                resourceY,
                `${String(amount).padStart(2, "0")}/${limit}`,
                {
                    fontSize: "14px",
                    color: "#ffffff",
                    fontStyle: "bold"
                }
            ).setOrigin(0, 0.5);

            panel.add(image);
            panel.add(amountText);

            // "+N" con lo que entrará antes del combate (solo recursos con producción;
            // la munición no tiene). No cuenta más de lo que cabe bajo el límite.
            const incoming = Math.min(
                Number(production[key]) || 0,
                Math.max(0, limit - amount)
            );

            if (incoming > 0) {
                panel.add(
                    this.add.text(
                        amountText.x + amountText.width + 4,
                        resourceY,
                        `+${incoming}`,
                        {
                            fontSize: "14px",
                            color: "#7CFC90",
                            fontStyle: "bold"
                        }
                    ).setOrigin(0, 0.5)
                );
            }
        });
    }

    // Barra vertical de combustible.
    // Jugador: esquina inferior derecha. Rival: esquina superior izquierda.
    // En ambas: ícono abajo, valor arriba, y el relleno sube desde el ícono.
    drawGasolineBar(player) {

        player.gasolineVisual?.destroy();

        const isOpponent = player === this.player2;

        const width = 24;
        const height = 180;

        const x = isOpponent ? 35 : 1565;
        const bottomY = isOpponent ? 210 : 840;   // el rival sube para no tapar su cementerio
        const topY = bottomY - height;

        const container = this.add.container(0, 0);
        player.gasolineVisual = container;

        const amount = Math.max(0, Number(player.gasoline) || 0);
        const ratio = Math.min(1, amount / GASOLINE_LIMIT);

        const graphics = this.add.graphics();

        // Fondo de la barra.
        graphics.fillStyle(0x252a38, 1);
        graphics.fillRoundedRect(x - width / 2, topY, width, height, width / 2);

        // Relleno naranja, de abajo hacia arriba.
        const fillHeight = Math.round(height * ratio);

        if (fillHeight > 0) {
            graphics.fillStyle(0xff8a1f, 1);
            graphics.fillRoundedRect(
                x - width / 2,
                bottomY - fillHeight,
                width,
                fillHeight,
                Math.min(width / 2, fillHeight / 2)
            );
        }

        // Borde.
        graphics.lineStyle(1, 0x78839c, 1);
        graphics.strokeRoundedRect(x - width / 2, topY, width, height, width / 2);

        const valueText = this.add.text(x, topY - 12, `${amount}/${GASOLINE_LIMIT}`, {
            fontSize: "12px",
            color: "#ffb15c",
            fontStyle: "bold"
        }).setOrigin(0.5);

        const icon = this.add.image(x, bottomY + 22, "Combustible").setDisplaySize(30, 30);

        // Rondas que faltan para la siguiente entrega de Combustible (cada 3).
        const timer = this.add.text(
            x, bottomY + 46,
            `↻ ${roundsUntilGasoline(this.gameState)}`,
            { fontSize: "13px", color: "#ffb15c", fontStyle: "bold" }
        ).setOrigin(0.5);

        container.add([graphics, valueText, icon, timer]);

        return container;
    }

    drawGrinder(player, x, y) {

        const isMine = player === this.player1;

        const image = this.add.image(x, y, "Picadora").setDisplaySize(90, 90);

        player.grinderVisual = image;

        // La del rival se ve (girada), pero no se puede usar.
        if (!isMine) {
            image.setRotation(Phaser.Math.DegToRad(180));
            return image;
        }

        image.setInteractive({ useHandCursor: true });

        image.on("pointerdown", (pointer) => {

            if (!pointer.rightButtonDown()) {
                this.showGrinderPopup();
            }
        });

        return image;
    }

    showGrinderResourcePopup() {

        if (!this.canActNow()) {
            this.showFloatingMessage(
                this.online && !this.isMyTurn() ? "No es tu turno." : "Espera a que terminen las animaciones.",
                "#ff7777"
            );
            return;
        }

        this.clearHandSelection();
        this.grinderPopup?.destroy();

        const player = this.player1;
        const canUse = player.health > GRINDER_HEALTH_COST;

        const popup = this.add.container(800, 450).setDepth(1000);
        this.grinderPopup = popup;

        popup.add([
            this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive(),
            this.add.rectangle(0, 0, 580, 340, 0x171923, 0.98).setStrokeStyle(2, 0x78839c).setInteractive(),
            this.add.text(0, -135, "PICADORA", { fontSize: "26px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5),
            this.add.text(
                0, -95,
                `Pierdes ${GRINDER_HEALTH_COST} de Salud y obtienes ${GRINDER_AMOUNT} del recurso que elijas.\nSolo puedes elegir recursos de los que tengas 0.`,
                { fontSize: "15px", color: "#cbd5e1", align: "center", wordWrap: { width: 520 } }
            ).setOrigin(0.5)
        ]);

        const feedback = this.add.text(0, 85, canUse ? "" : `Necesitas más de ${GRINDER_HEALTH_COST} de Salud.`, {
            fontSize: "14px",
            color: "#ff7777",
            align: "center"
        }).setOrigin(0.5);

        popup.add(feedback);

        GRINDER_OPTIONS.forEach(([resource, image], index) => {

            const x = (index - 1) * 170;
            const owned = player.resources[resource] ?? 0;

            // Cada opción se habilita sola: hay Salud suficiente y tienes 0 de ese recurso.
            const enabled = canUse && owned === 0;

            const button = this.add.rectangle(x, -5, 150, 130, enabled ? 0x343b4c : 0x252a38)
                .setStrokeStyle(2, enabled ? 0x7CFC90 : 0x78839c);

            const icon = this.add.image(x, -25, image).setDisplaySize(56, 56).setAlpha(enabled ? 1 : 0.4);

            const label = this.add.text(x, 25, `+${GRINDER_AMOUNT} ${image}`, {
                fontSize: "16px",
                color: enabled ? "#ffffff" : "#78839c",
                fontStyle: "bold"
            }).setOrigin(0.5);

            popup.add([button, icon, label]);

            if (canUse && owned > 0) {
                popup.add(
                    this.add.text(x, 50, `Tienes ${owned}`, {
                        fontSize: "12px",
                        color: "#ff7777"
                    }).setOrigin(0.5)
                );
            }

            if (!enabled) {
                return;
            }

            button.setInteractive({ useHandCursor: true });
            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));

            button.on("pointerdown", () => {

                if (!this.canActNow()) {
                    return;
                }

                const result = this.act({ type: "grind", resource });

                if (!result.success) {
                    feedback.setText(result.message);
                    return;
                }

                this.closeGrinderPopup();
                this.showGrinderResult(result);
            });
        });

        const close = this.add.rectangle(0, 125, 180, 40, 0x343b4c)
            .setStrokeStyle(2, 0xff7777)
            .setInteractive({ useHandCursor: true });

        close.on("pointerdown", () => this.closeGrinderPopup());

        popup.add([
            close,
            this.add.text(0, 125, "CERRAR", { fontSize: "16px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5)
        ]);
    }

    showGrinderPopup() {

        if (!this.canActNow()) {
            this.showFloatingMessage(
                this.online && !this.isMyTurn() ? "No es tu turno." : "Espera a que terminen las animaciones.",
                "#ff7777"
            );
            return;
        }

        this.clearHandSelection();
        this.grinderPopup?.destroy();

        const player = this.player1;
        const hasBoard = player.battlefield.some(Boolean) || player.productionZone.some(Boolean);

        const options = [
            {
                x: -150,
                title: "INTERCAMBIAR",
                detail: `Pierdes ${GRINDER_HEALTH_COST} de Salud\ny obtienes ${GRINDER_AMOUNT} de un recurso.\nUna vez por partida.`,
                enabled: !player.grinderUsed,
                reason: "Ya la usaste",
                action: () => this.showGrinderResourcePopup()
            },
            {
                x: 150,
                title: "SACRIFICAR",
                detail: "Envía una criatura de tu\ntablero al Cementerio.\nUna vez por turno.",
                enabled: !player.grinderSacrificeUsed && hasBoard,
                reason: player.grinderSacrificeUsed ? "Ya la usaste este turno" : "No tienes criaturas",
                action: () => {
                    this.closeGrinderPopup();
                    this.startGrinderSacrificeMode();
                }
            }
        ];

        const popup = this.add.container(800, 450).setDepth(1000);
        this.grinderPopup = popup;

        popup.add([
            this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive(),
            this.add.rectangle(0, 0, 580, 320, 0x171923, 0.98).setStrokeStyle(2, 0x78839c).setInteractive(),
            this.add.text(0, -130, "PICADORA", { fontSize: "26px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5)
        ]);

        for (const option of options) {

            const button = this.add.rectangle(option.x, -15, 250, 170, option.enabled ? 0x343b4c : 0x252a38)
                .setStrokeStyle(2, option.enabled ? 0x7CFC90 : 0x78839c);

            const title = this.add.text(option.x, -75, option.title, {
                fontSize: "18px", color: option.enabled ? "#ffffff" : "#78839c", fontStyle: "bold"
            }).setOrigin(0.5);

            const detail = this.add.text(option.x, -15, option.detail, {
                fontSize: "14px", color: option.enabled ? "#cbd5e1" : "#78839c", align: "center"
            }).setOrigin(0.5);

            popup.add([button, title, detail]);

            if (!option.enabled) {
                popup.add(this.add.text(option.x, 50, option.reason, {
                    fontSize: "13px", color: "#ff7777"
                }).setOrigin(0.5));
                continue;
            }

            button.setInteractive({ useHandCursor: true });
            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));
            button.on("pointerdown", option.action);
        }

        const close = this.add.rectangle(0, 120, 180, 40, 0x343b4c)
            .setStrokeStyle(2, 0xff7777)
            .setInteractive({ useHandCursor: true });

        close.on("pointerdown", () => this.closeGrinderPopup());

        popup.add([
            close,
            this.add.text(0, 120, "CERRAR", { fontSize: "16px", color: "#ffffff", fontStyle: "bold" }).setOrigin(0.5)
        ]);
    }

    closeGrinderPopup() {
        this.grinderPopup?.destroy();
        this.grinderPopup = null;
    }

    // Efectos visibles de usar la Picadora (quien la usó es el jugador activo).
    showGrinderResult(result) {

        const actor = this.gameState.currentPlayer;

        const hud = actor === this.player1
            ? this.player1HealthText
            : this.player2HealthText;

        hud.setText(Math.max(0, actor.health));
        this.showFloatingDamage(hud.x + 8, hud.y - 10, result.healthLost);
        this.flashRed(hud.x + 8, hud.y + 9, 70, 40);

        this.refreshResourcesPanels();
        this.showResourceGains({
            playerId: actor.id,
            gains: [{ resource: result.resource, amount: result.amountAdded }]
        });
    }

    drawCraftingPanel(x, y, width, height, player, playerName, enabled = true) {

        const panel = this.add.rectangle(
            x, y,
            width, height,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        // Imagen del botón de fabricación.
        const craftingImage = this.add.image(
            x, y,
            "Fabricación"
        );

        // Ajustar la imagen al tamaño del panel.
        craftingImage.setDisplaySize(
            width - 10,
            height - 10
        );

        // Panel del rival: se ve, pero no se puede abrir.
        if (!enabled) {
            craftingImage.setAlpha(0.3);
            return;
        }

        // Hacer que ambos elementos respondan al clic.
        panel.setInteractive({ useHandCursor: true });
        craftingImage.setInteractive({ useHandCursor: true });

        panel.on("pointerdown", () => {
            this.showCraftingPopup(player, playerName);
        });

        craftingImage.on("pointerdown", () => {
            this.showCraftingPopup(player, playerName);
        });
    }

    refreshResourcesPanels() {

        this.drawResourcesPanel(
            this.player1, 145, 750,
            this.getPlayerName(this.player1)
        );

        this.drawResourcesPanel(
            this.player2, 1455, 150,
            this.getPlayerName(this.player2)
        );

        this.drawGasolineBar(this.player1);
        this.drawGasolineBar(this.player2);
    }

    checkPendingDevour() {

        const player = this.gameState?.currentPlayer;

        if (!player?.pendingDevour || this.devourMode || this.gameOver || !this.canActNow()) {
            return;
        }

        this.openDevourPrompt();
    }

    // Devorar: se elige directamente en la mano y el resto del tablero se oscurece.
    openDevourPrompt() {

        this.clearHandSelection();

        this.devourMode = { selected: null, shade: null, ui: null, refreshButton: null };

        this.drawHand();          // aplica el estilo a las cartas de la mano
        this.drawDevourModeUi();
    }

    // Oscurecimiento, texto y botón. Se vuelve a dibujar tras buildBoard (clearBoard destruye todo).
    drawDevourModeUi() {

        const mode = this.devourMode;
        const pending = this.gameState?.currentPlayer?.pendingDevour;

        if (!mode || !pending) {
            return;
        }

        mode.shade?.destroy();
        mode.ui?.destroy();

        // Por debajo de la mano (depth 10) y por encima del resto del tablero; bloquea sus clics.
        mode.shade = this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.68)
            .setDepth(9)
            .setInteractive();

        const gain = ["attack", "health"]
            .filter(key => pending.stats?.[key])
            .map(key => `+${pending.stats[key]} ${key === "attack" ? "Ataque" : "Salud"}`)
            .join(" y ");

        const ui = this.add.container(0, 0).setDepth(12);
        mode.ui = ui;

        const hint = this.add.text(800, 395, `${pending.carrier.name}: elige una criatura de tu mano para devorar`, {
            fontSize: "26px", color: "#facc15", fontStyle: "bold", stroke: "#000000", strokeThickness: 5
        }).setOrigin(0.5);

        const detail = this.add.text(800, 430, `Gana ${gain}. La carta devorada tomará su lugar cuando caiga.`, {
            fontSize: "16px", color: "#e2e8f0", stroke: "#000000", strokeThickness: 4
        }).setOrigin(0.5);

        const button = this.add.rectangle(800, 495, 240, 50, 0x475569)
            .setStrokeStyle(2, 0xffffff)
            .setInteractive({ useHandCursor: true });

        const label = this.add.text(800, 495, "", {
            fontSize: "22px", color: "#ffffff", fontStyle: "bold"
        }).setOrigin(0.5);

        ui.add([hint, detail, button, label]);

        mode.refreshButton = () => {
            const picked = mode.selected !== null;
            label.setText(picked ? "DEVORAR" : "OMITIR");
            button.setFillStyle(picked ? 0x16a34a : 0x475569);
        };

        mode.refreshButton();

        button.on("pointerdown", () => this.finishDevour());
    }

    // Marcos de la mano: verde = se puede devorar, dorado = elegida, oscura = no se puede.
    applyDevourHandStyles() {

        const mode = this.devourMode;

        if (!mode || !this.handContainer) {
            return;
        }

        for (const card of this.handContainer.list) {

            card.devourFrame?.destroy();
            card.devourShade?.destroy();
            card.devourFrame = null;
            card.devourShade = null;

            if (!canBeDevoured(card.creature)) {
                card.devourShade = this.add.rectangle(0, 0, 215, 300, 0x000000, 0.6);
                card.add(card.devourShade);
                continue;
            }

            const selected = card.handIndex === mode.selected;

            card.devourFrame = this.add.rectangle(0, 0, 223, 308)
                .setStrokeStyle(selected ? 8 : 4, selected ? 0xfacc15 : 0x7CFC90);
            card.add(card.devourFrame);

            // Si la mano se redibujó, la elegida vuelve a quedar levantada.
            if (selected && this.selectedHandCard !== card) {
                this.selectedHandCard = card;
                this.raiseHandCard(card);
            }
        }
    }

    makeDevourCardInteractive(card) {

        const devourable = canBeDevoured(card.creature);

        card.setSize(215, 300);
        card.setInteractive({ useHandCursor: devourable });

        card.on("pointerover", () => this.raiseHandCard(card));
        card.on("pointerout", () => this.resetHandCard(card));   // la elegida se queda levantada

        card.on("pointerdown", pointer => {

            if (pointer.rightButtonDown()) {
                this.showCardPreview(card.creature, "creature");
                return;
            }

            if (!devourable) {
                this.showFloatingMessage("Esa carta no se puede devorar.", "#ff7777");
                return;
            }

            this.selectDevourCard(card);
        });
    }

    selectDevourCard(card) {

        const mode = this.devourMode;

        if (!mode) {
            return;
        }

        const previous = this.selectedHandCard;

        if (previous === card) {
            this.selectedHandCard = null;
            mode.selected = null;
            this.resetHandCard(card);
        } else {
            this.selectedHandCard = card;
            mode.selected = card.handIndex;
            this.raiseHandCard(card);

            if (previous) {
                this.resetHandCard(previous);
            }
        }

        this.applyDevourHandStyles();
        mode.refreshButton?.();
    }

    finishDevour() {

        const mode = this.devourMode;

        if (!mode) {
            return;
        }

        const handIndex = mode.selected;   // null = omitir

        mode.shade?.destroy();
        mode.ui?.destroy();
        this.devourMode = null;
        this.selectedHandCard = null;

        const result = this.act({ type: "devour", handIndex });

        this.drawHand();
        this.refreshBoardZones();
        this.refreshResourcesPanels();

        if (result?.abilityEvents?.length) {
            this.showStatEvents(result.abilityEvents);
        }
    }

    checkPendingSearch() {

        const player = this.gameState?.currentPlayer;

        if (!(player?.pendingSearch || player?.pendingRecover) || this.searchPrompt || this.gameOver || !this.canActNow()) {
            return;
        }

        if (player.pendingSearch) {
            this.openSearchPrompt();
        } else {
            this.openRecoverPrompt();
        }
    }

    // Evento ID 25: elegir hasta N cartas del Cementerio para devolverlas al Mazo.
    openRecoverPrompt() {

        const player = this.gameState.currentPlayer;
        const pending = player.pendingRecover;

        this.searchPrompt = true;

        this.showDeckPopup(player, this.getPlayerName(player), "graveyard", {
            count: pending.count,
            title: `Rescata hasta ${pending.count} cartas`,
            confirmLabel: "REGRESAR AL MAZO",
            noneLabel: "NO RESCATAR NINGUNA",
            onConfirm: indexes => {

                this.searchPrompt = null;

                const result = this.act({ type: "recover", indexes });

                if (!result?.success) {
                    this.showFloatingMessage(result?.message ?? "No se pudo rescatar.", "#ff7777");
                    return;
                }

                this.refreshDeckLabels();
                this.refreshGraveyardLabels();
            }
        });
    }

    refreshGraveyardLabels() {
        for (const player of [this.player1, this.player2]) {
            player.graveyardLabel?.setText(`CEMENTERIO\n${player.graveyard.length}`);
            this.refreshLossCounter(player, player.graveyard.length);
        }
    }

    refreshDeckLabels() {
        for (const player of [this.player1, this.player2]) {
            player.deckLabel?.setText(`MAZO\n${player.deck.length}`);
        }
    }

    // Evento ID 21: elegir hasta N cartas del Mazo con el visor del Mazo en modo selección.
    openSearchPrompt() {

        const player = this.gameState.currentPlayer;
        const pending = player.pendingSearch;

        this.searchPrompt = true;

        this.showDeckPopup(player, this.getPlayerName(player), "deck", {
            count: pending.count,
            title: `Busca hasta ${pending.count} cartas`,
            onConfirm: async indexes => {

                this.searchPrompt = null;

                const result = this.act({ type: "search", indexes });

                if (!result?.success) {
                    this.showFloatingMessage(result?.message ?? "No se pudo buscar.", "#ff7777");
                    return;
                }

                this.drawHand();
                this.refreshDeckLabels();
                await this.playDrawAnimation();
            }
        });
    }

    // Cartas que el rival tomó de su Mazo (solo en online).
    showSearchReveal(owner, cards) {

        if (!cards?.length) {
            return;
        }

        const layer = this.add.container(0, 0).setDepth(3300);

        const overlay = this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.8).setInteractive();
        overlay.on("pointerdown", () => layer.destroy());
        layer.add(overlay);

        layer.add(this.add.text(800, 60, `${this.getPlayerName(owner)} buscó en su Mazo`, {
            fontSize: "26px", color: "#facc15", fontStyle: "bold", stroke: "#000000", strokeThickness: 3
        }).setOrigin(0.5));

        const spacing = 260;

        cards.forEach((card, i) => {
            layer.add(
                this.drawAnyCard(card, 0, 0)
                    .setPosition(800 + (i - (cards.length - 1) / 2) * spacing, 450)
            );
        });

        layer.add(this.add.text(800, 860, "Clic para cerrar", { fontSize: "16px", color: "#e2e8f0" }).setOrigin(0.5));
    }
    
    showCraftingPopup(player, playerName) {

        // Solo el jugador activo puede fabricar. En online, quien no tiene el turno
        // puede abrir el menú, pero solo para consultar.
        if (!this.online && player !== this.gameState.currentPlayer) {
            console.warn("No Disponible");
            return;
        }

        const readOnly = Boolean(this.online) && !this.isMyTurn();

        // Solo el jugador activo puede fabricar.
        // if (player !== this.gameState.currentPlayer) {
        //     console.warn("No Disponible");
        //     return;
        // }

        // Cerrar la ventana anterior.
        if (this.craftingPopup) {
            this.craftingPopup.destroy();
        }

        // Cancelar cualquier carta seleccionada en la mano.
        this.clearHandSelection();

        // Herramienta recién elegida que espera saber a quién reemplaza.
        this.craftReplacement = null;

        const popup = this.add.container(800, 450);

        // Siempre por encima del tablero, la mano y los mensajes del juego.
        popup.setDepth(1000);

        this.craftingPopup = popup;

        // Capa oscura que cubre todo el tablero y bloquea sus clics.
        const overlay = this.add.rectangle(
            0, 0,
            1600, 900,
            0x000000,
            0.55
        ).setInteractive();

        popup.add(overlay);

        const background = this.add.image(
            0, 0,
            "Book"
        ).setDisplaySize(1100, 800).setInteractive();

        popup.add(background);

        // Carta del objeto bajo el cursor (la munición no tiene carta).
        let previewCard = null;

        const showItemPreview = (item) => {
            previewCard?.destroy();
            previewCard = null;

            // Munición y combustible: no tienen carta, se muestra el ícono
            // con la cantidad que se fabrica en la esquina inferior derecha.
            if (item.type === 2) {

                const size = 130;
                const key = this.textures.exists(item.name) ? item.name : "Desconocido";

                const iconBackground = this.add.rectangle(
                    0, 0, size / 0, size / 0, 0x171923, 0.5
                ).setStrokeStyle(1, 0xffffff);

                const icon = this.add.image(0, 0, key);
                icon.setScale(Math.min(size / icon.width, size / icon.height));

                // const badgeBackground = this.add.rectangle(
                //     size / 2 - 8, size / 2 - 8, 56, 32, 0x171923, 0.95
                // ).setStrokeStyle(1, 0xffffff);

                const badgeText = this.add.text(
                    size / 2 - 8, size / 2 - 8,
                    `x${item.quantity ?? 1}`,
                    {
                        fontSize: "48px",
                        color: "#ffffff",
                        fontStyle: "bold",
                        stroke: "#000000",
                        strokeThickness: 5,
                    }
                ).setOrigin(0.5);

                previewCard = this.add.container(230, -80, [iconBackground, icon, badgeText]);
                popup.add(previewCard);
                return;
            }

            previewCard = this.drawItemCard(item, 0, 0)
                .setScale(1)
                .setPosition(230, -80);

            popup.add(previewCard);
        };

        const hideItemPreview = () => {
            previewCard?.destroy();
            previewCard = null;
        };

        if (!this.craftingItems || this.craftingItems.length === 0) {

            const loadingText = this.add.text(
                0, 0,
                "No hay objetos de fabricación disponibles",
                {
                    fontSize: "18px",
                    color: "#ffffff"
                }
            ).setOrigin(0.5);

            popup.add(loadingText);

        } else {

            const resourceImages = {
                wood: "Madera",
                stone: "Piedra",
                hide: "Piel",
                metal: "Metal",
                polymer: "Polímero",
                berry: "Bayas",
                meat: "Carne",
                egg: "Huevo"
            };

            // Dos columnas con la misma cantidad de filas.
            const perColumn = Math.ceil(this.craftingItems.length / 2);
            const rowSpacing = Math.min(60, 560 / Math.max(1, perColumn - 1));
            const rowHeight = Math.min(52, rowSpacing - 4);

            this.craftingItems.forEach((item, index) => {

                const column = Math.floor(index / perColumn);
                const row = index % perColumn;

                const x = (column === 0 ? -185 : 45) - 218;
                const y = -280 + row * rowSpacing;

                // Fondo interactivo de la fila.
                const rowBackground = this.add.rectangle(
                    x + 55, y,
                    220, rowHeight,
                    0x6D4723,
                    readOnly ? 0.25 : 0.45
                ).setInteractive({ useHandCursor: true });

                popup.add(rowBackground);

                rowBackground.on("pointerover", () => showItemPreview(item));
                rowBackground.on("pointerout", hideItemPreview);

                // Imagen del objeto.
                const imageKey = this.textures.exists(item.name)
                    ? item.name
                    : "Desconocido";

                const itemImage = this.add.image(
                    x - 30, y,
                    imageKey
                ).setDisplaySize(36, 36);

                popup.add(itemImage);

                // Nombre del objeto.
                const itemName = this.add.text(
                    x + 5, y - 14,
                    item.name,
                    {
                        fontSize: "13px",
                        color: "#ffffff",
                        fontStyle: "bold"
                    }
                ).setOrigin(0, 0.5);

                popup.add(itemName);

                // Mostrar los materiales necesarios.
                let resourceX = x + 5;

                Object.entries(item.cost ?? {})
                    .filter(([resource, amount]) =>
                        resourceImages[resource] &&
                        Number(amount) > 0
                    )
                    .forEach(([resource, amount]) => {

                        const imageKey = resourceImages[resource];

                        const resourceImage = this.add.image(
                            resourceX, y + 13,
                            imageKey
                        ).setDisplaySize(20, 20);

                        const resourceAmount = this.add.text(
                            resourceX + 13, y + 13,
                            String(amount),
                            {
                                fontSize: "11px",
                                color: "#cbd5e1"
                            }
                        ).setOrigin(0, 0.5);

                        popup.add(resourceImage);
                        popup.add(resourceAmount);

                        resourceX += 42;
                    });

                // Al seleccionar la fila, intentar fabricar.
                rowBackground.on("pointerdown", () => {
                    this.handleCraftingSelection(item);
                });
            });
        }

        // ------------ Cinturón de Herramientas y Espacio de Domesticación ------------

        const SLOT_Y = 178;
        const SLOT_SCALE = 0.29;   // carta de 215 x 300 -> 62 x 87
        const toolbeltLayer = this.add.container(0, 0);
        popup.add(toolbeltLayer);

        const renderToolbelt = () => {

            // El popup pudo cerrarse mientras esperaba.
            if (!popup.active) {
                return;
            }

            toolbeltLayer.removeAll(true);

            const replacing = this.craftReplacement;

            // Panel y separador entre el cinturón y el Espacio de Domesticación.
            toolbeltLayer.add([
                this.add.rectangle(230, 168, 340, 166, 0xB38456, 0.6)
                    .setStrokeStyle(1, 0xC5AC96),
                this.add.rectangle(289, 170, 1, 140, 0xC0A182, 0.6)
            ]);

            // Títulos.
            toolbeltLayer.add([
                this.add.text(
                    168, 108,
                    replacing
                        ? `Reemplazar por ${replacing.name}`
                        : "CINTURÓN DE HERRAMIENTAS",
                    {
                        fontSize: replacing ? "11px" : "11px",
                        color: replacing ? "#facc15" : "#ffffff",
                        fontStyle: "bold",
                        align: "center",
                        wordWrap: { width: 215 }
                    }
                ).setOrigin(0.5),

                this.add.text(340, 108, "ESPACIO DE\nDOMESTICACIÓN", {
                    fontSize: "10px",
                    color: "#ffffff",
                    fontStyle: "bold",
                    align: "center"
                }).setOrigin(0.5)
            ]);

            // Una ranura: carta pequeña (o "Vacío") con área de clic.
            // onSelect solo se usa cuando la ranura se puede elegir.
            const addSlot = (x, item, onSelect = null) => {

                if (!item) {
                    toolbeltLayer.add([
                        this.add.rectangle(x, SLOT_Y, 62, 87, 0x404040, 0.35)
                            .setStrokeStyle(1, 0xC5AC96, 0.5)
                    ]);
                    return;
                }

                const card = this.drawItemCard(item, 0, 0)
                    .setScale(SLOT_SCALE)
                    .setPosition(x, SLOT_Y);

                const hit = this.add.rectangle(
                    x, SLOT_Y, 66, 91,
                    onSelect ? 0x7CFC90 : 0xffffff,
                    onSelect ? 0.1 : 0.001
                ).setInteractive({ useHandCursor: Boolean(onSelect) });

                if (onSelect) {
                    hit.setStrokeStyle(2, 0x7CFC90);
                }

                hit.on("pointerdown", (pointer) => {

                    if (pointer.rightButtonDown()) {
                        this.showCardPreview(item, "item");
                        return;
                    }

                    onSelect?.();
                });

                toolbeltLayer.add([card, hit]);
            };

            // Cinturón: 3 ranuras.
            for (let i = 0; i < 3; i++) {

                const tool = player.toolbelt[i];

                addSlot(
                    98 + i * 70,
                    tool,
                    replacing && tool ? () => this.confirmToolReplacement(replacing, i) : null
                );
            }

            // Espacio de Domesticación: una sola ranura.
            addSlot(340, player.tamingSlot);

            if (replacing) {

                const cancel = this.add.text(168, 237, "[ Cancelar ]", {
                    fontSize: "12px",
                    color: "#ff9999"
                }).setOrigin(0.5).setInteractive({ useHandCursor: true });

                cancel.on("pointerdown", () => {
                    this.craftReplacement = null;
                    this.refreshCraftingToolbelt();
                });

                toolbeltLayer.add(cancel);
            }
        };

        // Se redibuja en el siguiente fotograma para no destruir el botón
        // mientras Phaser todavía procesa su clic.
        this.refreshCraftingToolbelt = () => this.time.delayedCall(0, renderToolbelt);

        renderToolbelt();

        if (readOnly) {
            this.showCraftingFeedback(
                "No es tu turno: solo puedes consultar las recetas.",
                "#facc15"
            );
        }

        // ---------------- Cerrar ----------------

        const closeButton = this.add.image(
            230, 295,
            "Botón Cerrar"
        ).setDisplaySize(180, 60).setInteractive({ useHandCursor: true });

        closeButton.on("pointerdown", () => {

            popup.destroy();
            this.craftingPopup = null;
            this.craftingFeedback = null;
            this.craftReplacement = null;
            this.refreshCraftingToolbelt = null;
        });

        popup.add(closeButton);
    }

    
    handleCraftingSelection(item) {

        if (!this.canActNow()) {
            this.showCraftingFeedback(
                this.online && !this.isMyTurn()
                    ? "No es tu turno: solo puedes consultar las recetas."
                    : "Espera a que terminen las animaciones.",
                "#ff7777"
            );
            return;
        }

        // Elegir otra receta cancela una sustitución pendiente.
        this.craftReplacement = null;

        const player = this.gameState.currentPlayer;

        // Herramienta de domesticación y ya hay una equipada: pedir confirmación.
        if (item.type === 1 && player.tamingSlot && hasEnoughResources(player, item.cost)) {
            this.confirmTamingReplacement(item);
            return;
        }

        const result = this.act({ type: "craft", itemName: item.name, slotIndex: null });

        // Cinturón lleno: se elige la ranura directamente en el cinturón del menú.
        if (result.requiresSlotChoice) {
            this.craftReplacement = item;
            this.showCraftingFeedback(
                "Cinturón lleno: elige abajo qué herramienta reemplazar.",
                "#facc15"
            );
            this.refreshCraftingToolbelt?.();
            return;
        }

        this.handleCraftingResult(result);
    }

    // Popup pequeño: ¿reemplazar la herramienta del Espacio de Domesticación?
    confirmTamingReplacement(item) {

        const player = this.gameState.currentPlayer;

        this.craftConfirm?.destroy();

        const popup = this.add.container(800, 450).setDepth(1100);
        this.craftConfirm = popup;

        const overlay = this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.45).setInteractive();

        const box = this.add.rectangle(0, 0, 440, 160, 0x171923, 0.98)
            .setStrokeStyle(2, 0x78839c)
            .setInteractive();

        const text = this.add.text(
            0, -30,
            `Ya tienes ${player.tamingSlot.name} en el Espacio de Domesticación.\n¿Quieres reemplazarla por ${item.name}?`,
            {
                fontSize: "15px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: 400 }
            }
        ).setOrigin(0.5);

        popup.add([overlay, box, text]);

        const addButton = (x, label, color, action) => {

            const background = this.add.rectangle(x, 48, 150, 40, 0x343b4c)
                .setStrokeStyle(2, color)
                .setInteractive({ useHandCursor: true });

            const caption = this.add.text(x, 48, label, {
                fontSize: "15px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5);

            background.on("pointerdown", action);
            popup.add([background, caption]);
        };

        addButton(-85, "REEMPLAZAR", 0x7CFC90, () => {

            popup.destroy();
            this.craftConfirm = null;

            if (!this.canActNow()) {
                return;
            }

            const result = this.act({ type: "craft", itemName: item.name, slotIndex: null });
            this.handleCraftingResult(result);
        });

        addButton(85, "CANCELAR", 0xff7777, () => {
            popup.destroy();
            this.craftConfirm = null;
        });
    }

    // Se eligió la ranura del cinturón que será reemplazada.
    confirmToolReplacement(item, slotIndex) {

        if (!this.canActNow()) {
            return;
        }

        this.craftReplacement = null;

        const result = this.act({ type: "craft", itemName: item.name, slotIndex });

        this.handleCraftingResult(result);
    }

    showCraftingFeedback(text, color) {

        if (!this.craftingPopup || !this.craftingPopup.active) {
            return;
        }

        this.craftingFeedback?.destroy();

        this.craftingFeedback = this.add.text(
            0, 352,
            text,
            {
                fontSize: "14px",
                color,
                align: "center",
                wordWrap: { width: 850 }
            }
        ).setOrigin(0.5);

        this.craftingPopup.add(this.craftingFeedback);
    }

    handleCraftingResult(result) {

        if (!this.craftingPopup || !this.craftingPopup.active) {
            return;
        }

        this.showCraftingFeedback(
            result.message,
            result.success ? "#7CFC90" : "#ff7777"
        );

        if (result.success) {
            this.updateResourceDisplay();

            console.log("Fabricación exitosa:", result);
        } else {
            console.warn("No se pudo fabricar:", result.message);
        }

        // El cinturón del menú cambió (o hay que salir del modo reemplazo).
        this.refreshCraftingToolbelt?.();
    }

    //Actualiza todo lo relacionado con los valores mostrados en la interfaz
    updateResourceDisplay() {
        this.refreshResourcesPanels();
        this.refreshBoardZones();
    }

    showResourcesPopup(player, playerName) {
        // Si ya hay una ventana abierta, quitarla antes de crear otra.
        if (this.resourcesPopup) {
            this.resourcesPopup.destroy();
        }

        const popup = this.add.container(800, 450);
        this.resourcesPopup = popup;

        // Fondo de la ventana.
        const background = this.add.rectangle(
            0, 0,
            520, 430,
            0x171923,
            0.98
        ).setStrokeStyle(2, 0x78839c);

        popup.add(background);

        // Título.
        const title = this.add.text(
            0, -185,
            `${playerName} — RECURSOS`,
            {
                fontSize: "22px",
                color: "#ffffff",
                fontStyle: "bold"
            }
        ).setOrigin(0.5);

        popup.add(title);

        // Nombres legibles para mostrar en la ventana.
        const resourceNames = {
            wood: "Madera",
            stone: "Piedra",
            hide: "Piel",
            metal: "Metal",
            polymer: "Polímero",
            berry: "Bayas",
            meat: "Carne",
            egg: "Huevo",
            tranquilizerArrow: "Flecha Tranquilizante",
            tranquilizerDart: "Dardo Tranquilizante",
            //medicine: "Medicamento",
            //vegetableCake: "Pastel vegetal",
            //meatCake: "Pastel de carne"
        };

        const keys = Object.keys(resourceNames);

        keys.forEach((key, index) => {
            const column = index % 2;
            const row = Math.floor(index / 2);

            const textX = column === 0 ? -150 : 80;
            const textY = -130 + row * 60;

            const amount = player.resources[key] ?? 0;
            const limit = RESOURCE_LIMITS[key];

            const image = this.add.image(textX - 15, textY, `${resourceNames[key]}`).setDisplaySize(48, 48);

            const text = this.add.text(
                textX,
                textY,
                `  ${amount} / ${limit}`,
                {
                    fontSize: "22px",
                    color: "#ffffff"
                }
            );

            popup.add(image);
            popup.add(text);
        });

        // Botón para cerrar.
        // const closeButton = this.add.text(
        //     0, 185,
        //     "[ Cerrar ]",
        //     {
        //         fontSize: "16px",
        //         color: "#ff9999"
        //     }
        // ).setOrigin(0.5).setInteractive({ useHandCursor: true });

        const closeButton = this.add.image(
            0, 185,
            "Botón Cerrar"
        ).setDisplaySize(200, 72).setInteractive({ useHandCursor: true });

        closeButton.on("pointerdown", () => {
            popup.destroy();
            this.resourcesPopup = null;
        });

        popup.add(closeButton);
    }

    // --------------------------------------------------
    // JUGADOR 2: mitad superior, vista invertida
    // --------------------------------------------------

    drawPlayer2Board() {

        const playerName = this.getPlayerName(this.player2);

        // Identificación del rival.
        this.add.text(1400, 15, playerName.toUpperCase(), {
            fontSize: "18px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(1, 0);
        this.add.image(1422, 24, "Salud").setDisplaySize(30, 30);
        this.player2HealthText = this.add.text(1440, 17, Math.max(0, this.player2.health));
        this.add.image(1482, 24, "Ataque").setDisplaySize(26, 26);
        this.player2DamageText = this.add.text(
            1500, 17, calculatePlayerDamage(this.player2)
        );
        this.add.image(1542, 24, "Calavera").setDisplaySize(28, 28);
        this.player2CardLoses = this.add.text(1560, 17, cardsUntilLossDamage(this.player2));

        this.drawResourcesPanel(
            this.player2, 1455, 150, playerName
        );

        // Menú de Fabricación del rival: visible, pero sin acceso.
        this.drawCraftingPanel(
            1380, 310, 80, 80, this.player2, playerName, false
        );

        this.drawPlayer2Hand();

        // El cementerio es información pública; el mazo no.
        this.drawGraveyardPanel(this.player2, 80, 330);
        this.drawDeckPanel(this.player2, 1520, 330, playerName, false);

        this.drawGasolineBar(this.player2);
        this.drawGrinder(this.player2, 110, 120);
    }

    // --------------------------------------------------
    // CAMPO DE BATALLA COMPARTIDO
    // --------------------------------------------------

    drawSharedBattlefield() {
        // Fondo del campo compartido.
        this.add.rectangle(
            800, 450,
            980, 220,
            0x202634
        ).setStrokeStyle(2, 0x78839c);

        this.combatArrow = this.add.image(580, 450, "Flecha").setDisplaySize(82, 64);
        this.add.image(580, 450, "Combate").setDisplaySize(22, 22);

        this.refreshCombatArrow();
    }

    drawCreatureSlots(player, startX, y) {

        const visualKey = "battlefieldVisual";

        // Eliminar la representación anterior.
        if (!player[visualKey]) {
            player[visualKey] = this.add.container(0, 0);
        } else {
            player[visualKey].removeAll(true);
        }

        const battlefieldContainer = player[visualKey];

        for (let i = 0; i < 3; i++) {

            // La fila del rival se ve en espejo: su espacio 0
            // queda frente al espacio 2 del jugador activo.
            const displaySlot = player === this.player2 ? 2 - i : i;
            const x = laneX(displaySlot);

            // Fondo del espacio.
            const slotBackground = this.add.rectangle(
                x, y,
                60.2, 84,
                0x252a38
            ).setStrokeStyle(1, 0x78839c, 0.5);

            //volver aquí

            battlefieldContainer.add(slotBackground);

            const creature = player.battlefield[i];

            if (creature) {

                // Dibujar la criatura.
                const card = this.drawCreatureCard(
                    creature,
                    0,
                    0
                );

                card
                    .setScale(0.28)
                    .setPosition(x, y);

                card.creatureRef = creature;

                this.enableCardPreview(card, creature, "creature");
                // Girar las cartas del Jugador 2.
                if (player === this.player2) {
                    card.setRotation(
                        Phaser.Math.DegToRad(180)
                    );
                }

                battlefieldContainer.add(card);

            } 
            // else {

            //     const emptyText = this.add.text(
            //         x, y,
            //         `Espacio ${i + 1}`,
            //         {
            //             fontSize: "11px",
            //             color: "#ffffff",
            //             align: "center"
            //         }
            //     ).setOrigin(0.5);

            //     battlefieldContainer.add(emptyText);
            // }
        }
    }

    // --------------------------------------------------
    // JUGADOR 1: mitad inferior
    // --------------------------------------------------

    drawPlayer1Board() {

        const playerName = this.getPlayerName(this.player1);

        // Identificación del jugador activo.
        const nameText = this.add.text(15, 875, playerName.toUpperCase(), {
            fontSize: "18px",
            color: "#ffffff",
            fontStyle: "bold"
        });

        // Salud y daño a continuación del nombre.
        const statsX = nameText.x + nameText.width + 25;

        this.add.image(statsX, 884, "Salud").setDisplaySize(30, 30);
        this.player1HealthText = this.add.text(statsX + 18, 877, Math.max(0, this.player1.health));
        this.add.image(statsX + 60, 884, "Ataque").setDisplaySize(26, 26);
        this.player1DamageText = this.add.text(
            statsX + 78, 877, calculatePlayerDamage(this.player1)
        );
        this.add.image(statsX + 120, 884, "Calavera").setDisplaySize(28, 28);
        this.player1CardLoses = this.add.text(statsX + 138, 877, cardsUntilLossDamage(this.player1));

        // Mazo y cementerio.
        this.drawDeckPanel(this.player1, 80, 570, playerName);
        this.drawGraveyardPanel(this.player1, 1520, 570);

        // Recursos y fabricación.
        this.drawResourcesPanel(
            this.player1, 145, 750, playerName
        );

        this.drawCraftingPanel(
            210, 590, 80, 80, this.player1, playerName
        );

        this.drawGasolineBar(this.player1);
        this.drawGrinder(this.player1, 1490, 780);
    }

    
    drawPlayer2Hand() {

        // Eliminar la representación anterior si necesitamos redibujar la mano.
        if (this.player2HandContainer) {
            this.player2HandContainer.destroy();
        }

        this.player2HandContainer = this.add.container(0, 0);

        const hand = this.player2.hand;

        // Dimensiones originales de las cartas.
        const cardWidth = 215;
        const cardHeight = 300;

        // Escala y separación entre cartas.
        const cardScale = 0.6;
        const cardSpacing = 85;

        // Inclinación máxima de las cartas exteriores.
        const maxRotation = 12;

        const totalCards = hand.length;

        hand.forEach((card, index) => {

            // Distribuir las cartas simétricamente respecto al centro.
            const centerOffset = index - (totalCards - 1) / 2;

            const x = 800 + centerOffset * cardSpacing;

            // Las cartas suben progresivamente conforme se alejan del centro.
            const maxDrop = 35;
            const distanceFromCenter = Math.abs(centerOffset);

            const y = 100 - distanceFromCenter * (
                maxDrop / Math.max(1, (totalCards - 1) / 1.2)
            );

            // Calcular la inclinación del abanico.
            const rotation = centerOffset * (
                maxRotation / Math.max(1, (totalCards - 1) / 2)
            );

            // Crear el reverso de la carta.
            const cardBack = this.add.image(
                0,
                0,
                "Reverso Carta"
            );

            // Ajustar la imagen al tamaño de una carta.
            cardBack
                .setDisplaySize(cardWidth, cardHeight)
                .setRotation(
                    Phaser.Math.DegToRad(180 - rotation)
                );

            // Crear un contenedor para facilitar el escalado.
            const cardContainer = this.add.container(0, 0, [
                cardBack
            ]);

            cardContainer.setScale(cardScale);
            cardContainer.setPosition(x, y);

            this.player2HandContainer.add(cardContainer);
        });
    }
    
        drawHand() {

        if (this.handContainer) {
            this.handContainer.destroy();
        }

        // Por encima del tablero.
        this.handContainer = this.add.container(0, 0).setDepth(10);

        this.selectedHandCard = null;
        this.draggedCard = null;
        this.updateDropZoneHighlights(false);

        const hand = this.player1.hand;
        const cardScale = 0.6;
        const cardSpacing = 85;
        const maxRotation = 12;
        const totalCards = hand.length;

        // Solo se puede jugar durante el turno del Jugador 1.
        const canPlay = this.gameState?.currentPlayer === this.player1;

        hand.forEach((creature, index) => {

            const centerOffset = index - (totalCards - 1) / 2;
            const x = 800 + centerOffset * cardSpacing;

            const maxDrop = 35;
            const distanceFromCenter = Math.abs(centerOffset);

            const y = 798 + distanceFromCenter * (
                maxDrop / Math.max(1, (totalCards - 1) / 1.3)
            );

            const rotation = Phaser.Math.DegToRad(
                centerOffset * (maxRotation / Math.max(1, (totalCards - 1) / 2))
            );

            const card = this.drawAnyCard(creature, 0, 0);

            card
                .setScale(cardScale)
                .setPosition(x, y)
                .setRotation(rotation);

            // Posición original para regresar la carta.
            card.home = { x, y, rotation, scale: cardScale };
            card.handIndex = index;

            card.source = "hand";

            card.creature = creature;

            this.makeHandCardInteractive(card, canPlay);

            this.handContainer.add(card);
        });

        this.applyDevourHandStyles();
    }

    drawCardStack(player, x, y, width, height, containerName) {

        // Eliminar la representación anterior.
        if (player[containerName]) {
            player[containerName].destroy();
        }

        // El contenedor tendrá como origen el centro del mazo o cementerio.
        const stack = this.add.container(x, y);
        stack.setDepth(1);

        player[containerName] = stack;

        const cardCount = containerName === "deckVisual"
            ? player.deck.length
            : player.graveyard.length;

        if (cardCount === 0) {
            return stack;
        }

        // Determinar si las cartas pertenecen al Jugador 2.
        const rotation = player === this.player2
            ? Phaser.Math.DegToRad(180)
            : 0;

        // Crear tres cartas ligeramente desplazadas para simular una pila.
        const offsets = [
            { x: -3, y: 3 },
            { x: 0, y: 0 },
            { x: 3, y: -3 }
        ];

        offsets.forEach(offset => {

            const cardBack = this.add.image(
                offset.x,
                offset.y,
                "Reverso Carta"
            );

            cardBack
                .setDisplaySize(width - 8, height - 8)
                .setRotation(rotation);

            stack.add(cardBack);
        });

        return stack;
    }

    updateCardContainers() {

        // Actualizar el mazo y cementerio del Jugador 1.
        this.drawCardStack(
            this.player1, 80, 570, 86, 120, "deckVisual"
        );

        this.drawCardStack(
            this.player1, 1520, 570, 86, 120, "graveyardVisual"
        );

        // Actualizar el mazo y cementerio del Jugador 2.
        this.drawCardStack(
            this.player2, 1520, 330, 86, 120, "deckVisual"
        );

        this.drawCardStack(
            this.player2, 80, 330, 86, 120, "graveyardVisual"
        );
    }

    // --------------------------------------------------
    // INTERACCIÓN CON LA MANO DEL JUGADOR 1
    // --------------------------------------------------

    makeHandCardInteractive(card, canPlay) {

        // Devorando: la mano solo sirve para elegir qué devorar.
        if (this.devourMode) {
            this.makeDevourCardInteractive(card);
            return;
        }

        // Área de clic del tamaño completo de la carta.
        card.setSize(215, 300);
        card.setInteractive({
            useHandCursor: canPlay,
            draggable: canPlay
        });

        // Al pasar el mouse, levantar la carta para verla mejor.
        card.on("pointerover", () => {
            if (this.draggedCard) {
                return;
            }
            this.hoveredHandCard = card;
            this.raiseHandCard(card);
        });

        card.on("pointerout", () => {
            if (this.hoveredHandCard === card) {
                this.hoveredHandCard = null;
            }
            if (this.draggedCard === card) {
                return;
            }
            this.resetHandCard(card);
        });

        // Clic derecho: ampliar la carta (también fuera de tu turno).
        card.on("pointerdown", (pointer) => {

            if (pointer.rightButtonDown()) {
                card.ignoreDrag = true;
                this.showCardPreview(card.creature, "creature");
                return;
            }

            card.ignoreDrag = false;
            card.wasDragged = false;
        });

        if (!canPlay) {
            return;
        }

        card.on("pointerup", (pointer) => {
            if (pointer.rightButtonReleased() || card.wasDragged) {
                return;
            }
            this.toggleHandCardSelection(card);
        });

        card.on("dragstart", () => {

            if (card.ignoreDrag) {
                return;
            }

            card.wasDragged = true;
            this.draggedCard = card;

            this.clearHandSelection();

            this.tweens.killTweensOf(card);
            card.parentContainer?.bringToTop(card);

            card.setRotation(0).setScale(0.45);

            this.updateDropZoneHighlights(true);
        });

        card.on("drag", (pointer, dragX, dragY) => {
            if (card.ignoreDrag) {
                return;
            }
            card.setPosition(dragX, dragY);
        });

        card.on("dragend", (pointer) => {

            if (card.ignoreDrag) {
                card.ignoreDrag = false;
                return;
            }

            this.draggedCard = null;
            this.updateDropZoneHighlights(false);

            const dropZone = this.getDropZoneAt(pointer.x, pointer.y, card);

            if (!dropZone) {
                this.resetHandCard(card);
                return;
            }

                const played = this.tryPlayHandCard(card, dropZone);

            if (!played) {
                this.resetHandCard(card);
            }
        });
    }

    // El aviso de carta gratis y los botones de refabricar van sobre la mano, pero una carta
    // levantada (con el ratón encima, seleccionada o arrastrada) pasa por encima de ellos.
    syncHandOverlays() {

        const overlays = [this.recraftButton, this.freeCardReminder].filter(item => item?.active);

        if (overlays.length === 0) {
            return;
        }

        // Cartas que están "arriba": la arrastrada, la seleccionada y la que tiene el ratón.
        const raised = [this.draggedCard, this.selectedHandCard, this.hoveredHandCard]
            .filter(card => card?.active);

        for (const overlay of overlays) {

            const area = overlay.getBounds();

            // Al levantarse, la carta crece y sube; se amplía su área para anticiparlo.
            const covered = raised.some(card => {
                const rect = Phaser.Geom.Rectangle.Inflate(card.getBounds(), 20, 40);
                return Phaser.Geom.Rectangle.Overlaps(rect, area);
            });

            // Un arrastre siempre queda por encima de todo.
            overlay.setDepth(covered || this.draggedCard ? 9 : 11);
        }
    }

    update() {
        this.syncHandOverlays();
    }

    raiseHandCard(card) {

        if (!card.active) {
            return;
        }

        this.tweens.killTweensOf(card);
        this.handContainer.bringToTop(card);

        this.tweens.add({
            targets: card,
            x: card.home.x,
            y: card.home.y - 30,
            rotation: 0,
            scale: card.home.scale * 1.1,
            duration: 120
        });
    }

    resetHandCard(card) {

        if (!card.active) {
            return;
        }

        // La carta seleccionada se queda levantada.
        if (card === this.selectedHandCard) {
            this.raiseHandCard(card);
            return;
        }

        this.tweens.killTweensOf(card);
        if (card.handIndex != null) {
            card.parentContainer?.moveTo(card, card.handIndex);
        }

        this.tweens.add({
            targets: card,
            x: card.home.x,
            y: card.home.y,
            rotation: card.home.rotation,
            scale: card.home.scale,
            duration: 150
        });
    }

    toggleHandCardSelection(card) {

        if (this.selectedHandCard === card) {
            this.clearHandSelection();
            return;
        }

        const previous = this.selectedHandCard;
        this.selectedHandCard = card;

        if (previous) {
            this.resetHandCard(previous);
        }

        this.raiseHandCard(card);
        this.updateDropZoneHighlights(true);
    }

    clearHandSelection() {

        const previous = this.selectedHandCard;
        this.selectedHandCard = null;

        if (previous) {
            this.resetHandCard(previous);
        }

        this.updateDropZoneHighlights(false);
    }

    // --------------------------------------------------
    // PERSPECTIVA DEL JUGADOR ACTIVO
    // --------------------------------------------------

    // Construir todo el tablero con el jugador activo abajo
    // y su rival arriba.
    buildBoard() {

        this.clearBoard();

        // Online: siempre veo mi lado abajo. Local: el jugador activo.
        this.player1 = this.online
            ? this.gameState.players[this.online.myIndex]
            : this.gameState.currentPlayer;

        this.player2 = this.gameState.players.find(
            player => player !== this.player1
        );

        this.drawPlayer2Board();
        this.drawSharedBattlefield();
        this.drawPlayer1Board();
        this.refreshBoardZones();
        this.drawEndTurnButton();
        this.drawSurrenderButton();
        this.createDropZones();
        this.drawHand();
        this.drawTurnIndicator();

        this.add.text(385, 360, "CAMPO DE BATALLA", {
            fontSize: "12px",
            color: "#cbd5e1",
            fontStyle: "bold"
        }).setOrigin(0.5);

        this.drawDesyncWarning();
        this.drawPauseScreen();
        this.drawWaitingTurnNotice();
        this.applyDevourHandStyles();
    }

    // Eliminar todos los elementos visuales para volver a dibujarlos.
    clearBoard() {
        this.closeAllPopups();
        this.tweens.killAll();
        this.time.removeAllEvents();
        this.recraftButton = null;
        this.terrainVisual = null;

        this.children.list
            .slice()
            .forEach(child => child.destroy());

        // Referencias visuales guardadas en cada jugador.
        const visualKeys = [
            "resourcesPanel",
            "productionZoneVisual",
            "toolbeltVisual",
            "tamingSlotVisual",
            "battlefieldVisual",
            "deckVisual",
            "graveyardVisual",
            "deckLabel",
            "graveyardLabel",
            "tamingTargetVisual",
            "gasolineVisual"
        ];

        for (const player of this.gameState.players) {
            for (const key of visualKeys) {
                delete player[key];
            }
        }

        this.handContainer = null;
        this.player2HandContainer = null;
        this.craftingPopup = null;
        this.craftingFeedback = null;
        this.toolReplacementPopup = null;
        this.resourcesPopup = null;
        this.deckPopup = null;
        this.cardPreview = null;
        this.floatingMessage = null;
        this.selectedHandCard = null;
        this.sacrificeMode = null;
        this.activeMarkers = null;
        this.draggedCard = null;
        this.dropZones = null;
    }

    // Cierra todas las ventanas abiertas (Fabricación, Mazo, Cementerio, vista ampliada...).
    closeAllPopups() {

        // Mazo / Cementerio: también quita su máscara y sus listeners.
        this.closeDeckPopup?.();

        for (const key of ["craftingPopup", "craftConfirm", "toolReplacementPopup", "resourcesPopup", "grinderPopup"]) {

            if (this[key]?.active) {
                this[key].destroy();
            }

            this[key] = null;
        }

        this.craftingFeedback = null;
        this.craftReplacement = null;
        this.refreshCraftingToolbelt = null;

        this.hideCardPreview();
        this.cancelSacrificeMode();
    }

    // Pantalla para pasar el dispositivo sin revelar la mano.
    showTurnCurtain(onClose = null) {

        const curtain = this.add.container(0, 0).setDepth(4000);

        const background = this.add.rectangle(
            800, 450,
            1600, 900,
            0x0b0d14,
            1
        ).setInteractive();

        const title = this.add.text(
            800, 420,
            `TURNO DE ${this.getPlayerName(this.player1).toUpperCase()}`,
            {
                fontSize: "36px",
                color: "#ffffff",
                fontStyle: "bold"
            }
        ).setOrigin(0.5);

        const hint = this.add.text(
            800, 480,
            "Haz clic para comenzar",
            {
                fontSize: "18px",
                color: "#cbd5e1"
            }
        ).setOrigin(0.5);

        curtain.add([background, title, hint]);

        // Cerrar al soltar el clic para que no llegue al tablero.
        let armed = false;

        background.on("pointerdown", () => {
            armed = true;
        });

        background.on("pointerup", () => {
            if (armed) {
                curtain.destroy();
                onClose?.();
            }
        });
    }

    // --------------------------------------------------
    // ANIMACIÓN DE ROBO DE CARTAS
    // --------------------------------------------------

    async playDrawAnimation() {

        const player = this.player1;
        const drawn = player.drawnThisTurn ?? [];

        // Evitar repetir la animación si el tablero se redibuja.
        player.drawnThisTurn = [];

        if (drawn.length === 0 || !this.handContainer) {
            return;
        }

        // Las cartas robadas son las últimas de la mano.
        const firstIndex = player.hand.length - drawn.length;

        const cards = this.handContainer.list
            .filter(card => card.handIndex >= firstIndex)
            .sort((a, b) => a.handIndex - b.handIndex);

        if (cards.length === 0) {
            return;
        }

        // wait() se salta si una animación anterior se omitió con clic.
        this.skipCombat = false;

        // Bloquea la mano mientras las cartas viajan.
        const blocker = this.add.rectangle(
            800, 450, 1600, 900, 0x000000, 0.001
        ).setDepth(2000).setInteractive();

        const deck = { x: 80, y: 570 };

        cards.forEach(card => card.setVisible(false));

        // El contador del mazo baja conforme sale cada carta.
        let remaining = player.deck.length + cards.length;
        player.deckLabel?.setText(`MAZO\n${remaining}`);

        await Promise.all(cards.map(async (card, index) => {

            await this.wait(index * 220);

            remaining--;
            player.deckLabel?.setText(`MAZO\n${remaining}`);

            const back = this.add.image(deck.x, deck.y, "Reverso Carta")
                .setDisplaySize(86, 120)
                .setDepth(2100);

            // 1. Viaja del Mazo a su lugar en la Mano.
            await this.tweenAsync({
                targets: back,
                x: card.home.x,
                y: card.home.y,
                rotation: card.home.rotation,
                displayWidth: 215 * card.home.scale,
                displayHeight: 300 * card.home.scale,
                duration: 550,
                ease: "Cubic.easeOut"
            });

            // 2. Se voltea para mostrar la carta.
            await this.tweenAsync({ targets: back, scaleX: 0, duration: 120 });
            back.destroy();

            const fullScale = card.home.scale;

            card.scaleX = 0;
            card.setVisible(true);

            await this.tweenAsync({
                targets: card,
                scaleX: fullScale,
                duration: 120
            });
        }));

        blocker.destroy();
    }

    // --------------------------------------------------
    // ZONAS DONDE SE PUEDEN COLOCAR CARTAS
    // --------------------------------------------------

    createDropZones() {

        const zones = [
            {
                zone: "tamingSlot",
                slotIndex: null,
                x: 1150, y: 635,
                width: 283, height: 130
            },
            {
                zone: "terrain",
                slotIndex: null,
                x: TERRAIN_X, y: TERRAIN_Y,
                width: 76, height: 100
            },
            ...[0, 1, 2].map(i => ({
                zone: "productionZone",
                slotIndex: i,
                x: laneX(i), y: 647,
                width: LANE_SPACING - 16, height: 105
            })),
            ...[0, 1, 2].map(i => ({
                zone: "battlefield",
                slotIndex: i,
                x: laneX(i), y: 509,
                width: LANE_SPACING - 16, height: 105
            })),
            {
                zone: "activate",
                slotIndex: null,
                x: 800, y: 450,
                width: 980, height: 220
            }
        ];

        this.dropZones = zones.map(dropZone => {

            const rect = this.add.rectangle(
                dropZone.x, dropZone.y,
                dropZone.width, dropZone.height,
                0x7CFC90, 0
            ).setDepth(5).setInteractive();

            // Solo reciben clics mientras hay una carta seleccionada.
            rect.input.enabled = false;

            rect.on("pointerdown", (pointer) => {
                if (pointer.rightButtonDown() || !this.selectedHandCard) {
                    return;
                }
                this.tryPlayHandCard(this.selectedHandCard, dropZone);
            });

            return { ...dropZone, rect };
        });
    }

    isDropZoneAvailable(dropZone, card) {

        if (!card) {
            return false;
        }

        // Utilidades: Terreno solo en su espacio; Consumible y Evento, sobre el Campo de Batalla.
        const isUtility = Boolean(card.creature?.isUtility);

        if (dropZone.zone === "terrain") {
            return isUtility && card.source === "hand" && card.creature.type === "Terreno";
        }

        if (dropZone.zone === "activate") {
            return isUtility && card.source === "hand" &&
                ["Consumible", "Evento"].includes(card.creature.type);
        }

        if (isUtility) {
            return false;
        }
        if (dropZone.zone === "tamingSlot") {
            return card.source === "hand"
                ? this.player1.tamingTargets.includes(null)   // hay un espacio libre
                : !card.creature?.isTamed;                    // seguir domando esa criatura
        }

        // El tablero acepta criaturas domesticadas o, si aún no has
        // colocado ninguna, una criatura común directamente de la mano.
        const canPlace = card.source === "taming"
            ? card.creature?.isTamed
            : !this.player1.freeCommonUsed && card.creature?.rarity === 0 && !card.creature.isUtility;

        if (!canPlace) {
            return false;
        }

        return !this.player1[dropZone.zone][dropZone.slotIndex];
    }

    // Saca una carta de su zona y la pone por encima de todo el tablero.
    liftCard(card) {

        if (card.parentContainer) {
            card.parentContainer.remove(card);
            this.add.existing(card);
        }

        card.setDepth(2550);
    }

    updateDropZoneHighlights(active) {

        if (!this.dropZones) {
            return;
        }

        const card = this.draggedCard ?? this.selectedHandCard;

        for (const dropZone of this.dropZones) {

            const enabled = active && this.isDropZoneAvailable(dropZone, card);

            dropZone.rect.input.enabled = enabled;

            if (enabled) {
                dropZone.rect
                    .setFillStyle(0x7CFC90, 0.12)
                    .setStrokeStyle(2, 0x7CFC90);
            } else {
                dropZone.rect
                    .setFillStyle(0x7CFC90, 0)
                    .setStrokeStyle();
            }
        }
    }

    // Devuelve la zona bajo el puntero. Si hay varias superpuestas, prefiere la que
    // acepta la carta; si ninguna la acepta, devuelve la primera para poder explicar el error.
    getDropZoneAt(x, y, card = null) {

        const matching = this.dropZones.filter(dropZone =>
            dropZone.rect.getBounds().contains(x, y)
        );

        if (card) {
            const available = matching.find(dropZone => this.isDropZoneAvailable(dropZone, card));

            if (available) {
                return available;
            }
        }

        return matching[0] ?? null;
    }

    tryPlayHandCard(card, dropZone) {

        if (!this.canActNow()) {
            this.showFloatingMessage(
                this.online?.begun ? "No es tu turno." : "Esperando al rival...",
                "#ff7777"
            );
            return false;
        }

        // Consumibles y Eventos: se activan al soltarlos sobre el Campo de Batalla.
        if (dropZone.zone === "activate") {

            // Pide elegir una criatura (ID 14): la carta vuelve a la mano hasta elegir.
            if (utilityNeedsTarget(card.creature)) {
                this.startUtilityTargetMode(card.handIndex);
                return false;
            }

            return this.activateUtility({ type: "activateUtility", handIndex: card.handIndex });
        }

        let action;

        if (dropZone.zone === "terrain") {

            action = { type: "placeTerrain", handIndex: card.handIndex };

        } else if (dropZone.zone === "tamingSlot") {

            action = card.source === "hand"
                ? { type: "startTaming", handIndex: card.handIndex }
                : { type: "continueTaming", tamingIndex: this.player1.tamingTargets.indexOf(card.creature) };

        } else if (card.source === "taming") {

            action = {
                type: "placeTamed",
                tamingIndex: this.player1.tamingTargets.indexOf(card.creature),
                zone: dropZone.zone,
                slotIndex: dropZone.slotIndex
            };

        } else {

            // Carta de la mano soltada en el tablero.
            action = {
                type: "placeFirst",
                handIndex: card.handIndex,
                zone: dropZone.zone,
                slotIndex: dropZone.slotIndex
            };
        }

        const snapshot = (this.placementSwapsZones(action) || action.type === "placeTerrain")
            ? this.captureCombatSnapshot()
            : null;

        const result = this.act(action);

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return false;
        }

        // Verde: domesticada o colocada. Amarillo: proceso a medias.
        const color = result.stage === "tamed" || result.placed
            ? "#7CFC90"
            : "#facc15";

        this.showFloatingMessage(result.message, color);

        // Terreno que transforma criaturas (ID 83 y 84).
        if (action.type === "placeTerrain" && this.hasTransformEvent(result)) {
            this.time.delayedCall(0, () => this.runTerrainPlacement(result, snapshot));
            return true;
        }

        // Habilidad 71: animar el cambio de zonas del rival.
        if (snapshot && action.type !== "placeTerrain") {
            this.time.delayedCall(0, () => this.runPlacementSwap(result, snapshot));
            return true;
        }

        // Redibujar en el siguiente fotograma para no destruir
        // la carta mientras Phaser aún procesa su evento.
        this.time.delayedCall(0, () => {
            this.drawHand();
            this.refreshBoardZones();
            this.refreshResourcesPanels();
            this.showStatEvents(result.abilityEvents);
            this.checkPendingDevour();
        });
        return true;
    }

    // Posición en pantalla de una criatura que está en el tablero.
    findCreaturePosition(creature) {

        for (const player of [this.player1, this.player2]) {
            for (const key of ["battlefieldVisual", "productionZoneVisual"]) {

                const card = player[key]?.list.find(child => child.creatureRef === creature);

                if (card) {
                    return { x: card.x, y: card.y };
                }
            }
        }

        return null;
    }

    // "+N" flotante sobre cada carta cuyas estadísticas cambiaron,
    // y recursos ganados al colocarse una criatura.
    showStatEvents(events = []) {

        for (const event of events) {

            const position = this.findCreaturePosition(event.creature);

            if (!position) {
                continue;
            }

            // Terreno colocado por una habilidad (ID 86).
            if (event.type === "terrain") {
                this.showFloatingMessage(`${event.card.name} entró al espacio de Terreno.`, "#facc15");
                this.pulseTerrain();
                continue;
            }

            if (event.type === "production") {

                const resources = (event.gains ?? [])
                    .map(gain => ({
                        image: PRODUCTION_RESOURCES.find(([key]) => key === gain.resource)?.[1],
                        amount: gain.amount
                    }))
                    .filter(resource => resource.image);

                if (resources.length > 0) {
                    this.showProductionPopup({ ...position, resources });
                }

                continue;
            }

            // Estado aplicado al colocarse (ID 77).
            if (event.type === "status") {
                this.showStatusEvent(event, {
                    base: new Map([[event.creature, position]]),
                    cards: new Map()
                });
                continue;
            }

            // Zonas del rival intercambiadas (ID 71).
            if (event.type === "swap") {
                this.showFloatingMessage("¡Las zonas del rival se intercambiaron!", "#facc15");
                continue;
            }

            if (event.type === "counter") {
                this.showCounterEvent(event, {
                    base: new Map([[event.creature, position]]),
                    cards: new Map()
                });
                continue;
            }

            if (event.type !== "stats") {
                continue;
            }

            // Ataque y Salud se apilan para que no se encimen.
            [["attack", "Ataque"], ["health", "Salud"]]
                .filter(([stat]) => event.changes[stat])
                .forEach(([stat, icon], index) => {
                    this.showStatChange(position.x, position.y, event.changes[stat], icon);
                });
        }
    }

    // "+N" / "-N" sobre una carta durante las animaciones de la ronda.
    showStatsEvent(event, snapshot) {

        const base = snapshot.base.get(event.creature);

        if (!base) {
            return;
        }

        [["attack", "Ataque"], ["health", "Salud"]]
            .filter(([stat]) => event.changes[stat])
            .forEach(([stat, icon], index) => {
                this.showStatChange(base.x, base.y, event.changes[stat], icon);
                this.bumpCardStat(snapshot, event.creature, stat, event.changes[stat]);
            });
    }

    showFloatingMessage(text, color = "#ffffff") {

        if (this.floatingMessage) {
            this.floatingMessage.destroy();
        }

        const message = this.add.text(800, 450, text, {
            fontSize: "12px",
            color,
            // backgroundColor: "#171923",
            padding: { x: 10, y: 6 }
        }).setOrigin(0.5).setDepth(200);

        this.floatingMessage = message;

        this.tweens.add({
            targets: message,
            alpha: 0,
            y: 460,
            delay: 600,
            duration: 750,
            onComplete: () => message.destroy()
        });
    }

    // --------------------------------------------------
    // ELEMENTO VISUAL REUTILIZABLE
    // --------------------------------------------------

    drawPanel(x, y, width, height, label) {
        this.add.rectangle(
            x, y,
            width, height,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        this.add.text(x, y, label, {
            fontSize: "12px",
            color: "#ffffff",
            align: "center",
            wordWrap: {
                width: width - 20
            }
        }).setOrigin(0.5);
    }

    // --------------------------------------------------
    // CONTROL DE TURNOS
    // --------------------------------------------------

    drawEndTurnButton() {

        const x = 1450;
        const y = 450;
        const enabled = this.isMyTurn();

        const button = this.add.rectangle(
            x, y,
            140, 50,
            0x343b4c
        ).setStrokeStyle(2, 0x78839c);

        const buttonText = this.add.text(
            x, y,
            enabled ? "TERMINAR\nTURNO" : "TURNO DEL\nRIVAL",
            {
                fontSize: "14px",
                color: enabled ? "#ffffff" : "#78839c",
                fontStyle: "bold",
                align: "center"
            }
        ).setOrigin(0.5);

        // Fuera de tu turno el botón no hace nada.
        if (enabled) {

            button.setInteractive({ useHandCursor: true });

            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));

            button.on("pointerdown", () => {
                this.handleEndTurn();
            });
        }

        this.endTurnButton = this.add.container(0, 0, [button, buttonText]);
    }

    drawSurrenderButton() {

        const x = 1450;
        const y = 492;
        const enabled = this.isMyTurn() && !this.gameState.gameOver;

        const button = this.add.rectangle(
            x, y,
            80, 25,
            0x343b4c
        ).setStrokeStyle(2, enabled ? 0xb45454 : 0x78839c);

        const buttonText = this.add.text(
            x, y,
            enabled ? "RENDIRSE" : "TURNO DEL\nRIVAL",
            {
                fontSize: "14px",
                color: enabled ? "#ff9a9a" : "#78839c",
                fontStyle: "bold",
                align: "center"
            }
        ).setOrigin(0.5);

        // Fuera de tu turno el botón no hace nada.
        if (enabled) {

            button.setInteractive({ useHandCursor: true });

            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));

            button.on("pointerdown", pointer => {

                if (pointer.rightButtonDown()) {
                    return;
                }

                this.openSurrenderConfirm();
            });
        }

        this.surrenderButton = this.add.container(0, 0, [button, buttonText]);
    }

    // Ventana de confirmación antes de rendirse.
    openSurrenderConfirm() {

        if (
            this.surrenderConfirm?.active ||
            this.combatAnimating ||
            this.gameState.gameOver ||
            !this.canActNow()
        ) {
            return;
        }

        const dialog = this.add.container(0, 0).setDepth(3400);
        this.surrenderConfirm = dialog;

        // Cubre el tablero y bloquea sus clics.
        const shade = this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.7).setInteractive();
        const panel = this.add.rectangle(800, 450, 460, 220, 0x252a38).setStrokeStyle(2, 0x78839c);

        const title = this.add.text(800, 395, "¿Quieres rendirte?", {
            fontSize: "26px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        const hint = this.add.text(800, 435, "Tu rival ganará la partida.", {
            fontSize: "15px",
            color: "#cbd5e1"
        }).setOrigin(0.5);

        dialog.add([shade, panel, title, hint]);

        const addButton = (x, label, stroke, textColor, onClick) => {

            const box = this.add.rectangle(x, 505, 190, 46, 0x343b4c)
                .setStrokeStyle(2, stroke)
                .setInteractive({ useHandCursor: true });

            const text = this.add.text(x, 505, label, {
                fontSize: "15px",
                color: textColor,
                fontStyle: "bold"
            }).setOrigin(0.5);

            box.on("pointerover", () => box.setFillStyle(0x4a5368));
            box.on("pointerout", () => box.setFillStyle(0x343b4c));
            box.on("pointerdown", pointer => {
                if (!pointer.rightButtonDown()) {
                    onClick();
                }
            });

            dialog.add([box, text]);
        };

        addButton(700, "CANCELAR", 0x78839c, "#ffffff", () => this.closeSurrenderConfirm());
        addButton(900, "SÍ, RENDIRME", 0xb45454, "#ff9a9a", () => this.confirmSurrender());
    }

    closeSurrenderConfirm() {

        if (this.surrenderConfirm?.active) {
            this.surrenderConfirm.destroy();
        }

        this.surrenderConfirm = null;
    }

    confirmSurrender() {

        this.closeSurrenderConfirm();

        if (this.combatAnimating || this.gameState.gameOver || !this.canActNow()) {
            return;
        }

        const result = this.act({ type: "surrender" });

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return;
        }

        this.cancelSacrificeMode();
        this.closeAllPopups();
        this.clearHandSelection();
        this.hideCardPreview();

        this.showVictoryScreen(this.gameState.winner);
    }

    // Botones debajo del Espacio de Domesticación:
    //  1. Fabricar otra vez la última herramienta de domesticación.
    //  2. Fabricar munición para la herramienta que está equipada.
    drawRecraftTamingButton() {

        if (this.recraftButton) {
            this.recraftButton.destroy();
        }

        const container = this.add.container(0, 0);
        this.recraftButton = container;
        container.setDepth(11);

        const player = this.player1;

        // 1. Herramienta de domesticación.
        const lastItem = this.craftingItems.find(
            item => item.name === player.lastTamingItemName
        );

        if (lastItem) {

            const blocked = player.tamingSlot
                ? `Aún tienes ${player.tamingSlot.name} en el Espacio de Domesticación.`
                : null;

            this.drawCraftShortcut(
                container, 1150, 718,
                lastItem,
                `↻ ${lastItem.name}`,
                blocked
            );
        }

        // 2. Munición de la herramienta equipada.
        const ammo = getToolAmmo(player.tamingSlot);

        if (ammo) {

            const ammoItem = this.craftingItems.find(
                item => item.name === ammo.name
            );

            if (ammoItem) {

                const current = player.resources[ammo.resource] ?? 0;
                const limit = RESOURCE_LIMITS[ammo.resource] ?? 0;

                const blocked = current >= limit
                    ? `Ya tienes la cantidad máxima de ${ammo.name}.`
                    : null;

                this.drawCraftShortcut(
                    container, 1150, 752,
                    ammoItem,
                    `+${ammoItem.quantity ?? 1} ${ammo.name}`,
                    blocked
                );
            }
        }

        return container;
    }

    // Aviso mientras el jugador aún puede colocar una criatura común sin domesticar.
    drawFreeCardReminder() {

        if (this.freeCardReminder?.active) {
            this.freeCardReminder.destroy();
        }

        this.freeCardReminder = null;

        const player = this.player1;

        const available =
            this.isMyTurn() &&
            !player.freeCommonUsed &&
            player.hand.some(creature => creature.rarity === 0 && !creature.isUtility);

        if (!available) {
            return;
        }

        const x = 1182;
        const y = 805;

        const background = this.add.rectangle(
            x, y, 220, 72, 0x252a38
        ).setStrokeStyle(2, 0x7CFC90);

        const title = this.add.text(
            x, y - 10,
            "CARTA COMÚN GRATIS DISPONIBLE",
            {
                fontSize: "12px",
                color: "#7CFC90",
                fontStyle: "bold",
                align: "center"
            }
        ).setOrigin(0.5);

        const hint = this.add.text(
            x, y + 10,
            "No requiere ser domesticada",
            {
                fontSize: "11px",
                color: "#7CFC90",
                align: "center"
            }
        ).setOrigin(0.5);

        const reminder = this.add.container(0, 0, [background, title, hint]);
        this.freeCardReminder = reminder;
        reminder.setDepth(11);

        // Pulso suave para que llame la atención sin molestar.
        this.tweens.add({
            targets: background,
            alpha: { from: 1, to: 0.55 },
            duration: 900,
            yoyo: true,
            repeat: -1
        });
    }

    // Botón rápido para fabricar un objeto. Muestra su costo
    // (en rojo lo que no alcanza). Si blockedMessage tiene texto,
    // el botón no fabrica y muestra ese aviso.
    drawCraftShortcut(container, x, y, item, labelText, blockedMessage = null) {

        const player = this.player1;

        const canAfford = hasEnoughResources(player, item.cost);
        const available = !blockedMessage && canAfford;

        const background = this.add.rectangle(
            x, y,
            283, 28,
            available ? 0x343b4c : 0x252a38
        ).setStrokeStyle(1, available ? 0x7CFC90 : 0x78839c);

        const label = this.add.text(
            x - 132, y,
            labelText,
            {
                fontSize: "11px",
                color: available ? "#ffffff" : "#78839c",
                fontStyle: "bold"
            }
        ).setOrigin(0, 0.5);

        container.add([background, label]);

        const resourceImages = {
            wood: "Madera",
            stone: "Piedra",
            hide: "Piel",
            metal: "Metal",
            polymer: "Polímero",
            berry: "Bayas",
            meat: "Carne",
            egg: "Huevo"
        };

        let costX = label.x + label.width + 14;

        Object.entries(item.cost ?? {})
            .filter(([resource, amount]) =>
                resourceImages[resource] && Number(amount) > 0
            )
            .forEach(([resource, amount]) => {

                const hasEnough =
                    (player.resources[resource] ?? 0) >= amount;

                const icon = this.add.image(
                    costX, y,
                    resourceImages[resource]
                ).setDisplaySize(16, 16)
                .setAlpha(available ? 1 : 0.5);

                const amountText = this.add.text(
                    costX + 10, y,
                    String(amount),
                    {
                        fontSize: "11px",
                        color: hasEnough ? "#cbd5e1" : "#ff7777"
                    }
                ).setOrigin(0, 0.5);

                container.add([icon, amountText]);

                costX += 32;
            });

        background.setInteractive({ useHandCursor: true });

        background.on("pointerover", () => {
            if (available) {
                background.setFillStyle(0x4a5368);
            }
        });

        background.on("pointerout", () => {
            background.setFillStyle(available ? 0x343b4c : 0x252a38);
        });

        background.on("pointerdown", (pointer) => {

            if (pointer.rightButtonDown()) {
                return;
            }

            if (blockedMessage) {
                this.showFloatingMessage(blockedMessage, "#ff7777");
                return;
            }

            if (!this.canActNow()) {
                this.showFloatingMessage("No es tu turno.", "#ff7777");
                return;
            }

            const result = this.act({ type: "craft", itemName: item.name, slotIndex: null });

            this.showFloatingMessage(
                result.message,
                result.success ? "#7CFC90" : "#ff7777"
            );

            if (result.success) {
                // Redibujar en el siguiente fotograma para no destruir
                // el botón mientras Phaser procesa su clic.
                this.time.delayedCall(0, () => {
                    this.refreshBoardZones();
                    this.refreshResourcesPanels();
                });
            }
        });
    }

    // Aviso parpadeante en medio de la pantalla cuando no es mi turno.
    drawWaitingTurnNotice() {

        this.waitingTurnText = null;

        if (!this.online || this.isMyTurn() || this.gameState.gameOver) {
            return;
        }

        const text = this.add.text(
            800, 450,
            `Turno de ${this.getPlayerName(this.player2)}, esperando...`,
            {
                fontSize: "30px",
                color: "#ffffff",
                fontStyle: "bold",
                stroke: "#000000",
                strokeThickness: 5
            }
        ).setOrigin(0.5).setDepth(30);

        this.tweens.add({
            targets: text,
            alpha: { from: 1, to: 0.25 },
            duration: 800,
            yoyo: true,
            repeat: -1
        });

        this.waitingTurnText = text;
    }

    drawTurnIndicator() {

        this.add.rectangle(
            150, 450, 230, 30, 0x252a38 , 0.5
        ).setStrokeStyle(1, 0x78839c, 0.5);

        this.turnIndicator = this.add.text(
            150, 450,
            "",
            {
                fontSize: "11px",
                color: "#94a3b8",
                align: "center"
            }
        ).setOrigin(0.5);

        this.updateTurnIndicator();
    }

    updateTurnIndicator() {
        this.turnIndicator.setText(
            `Turno ${this.gameState.turnNumber} — ${this.getPlayerName(this.gameState.currentPlayer)}`
        );

        this.turnIndicator.setText(
            `Ronda ${this.gameState.roundNumber + 1} · Turno ${this.gameState.turnNumber} — ${this.getPlayerName(this.gameState.currentPlayer)}`
        );
        
        this.refreshCombatArrow();
    }

    // La flecha indica la dirección del combate desde MI perspectiva: a la derecha si yo cierro la
    // ronda (soy el último en jugar), a la izquierda si la cierra el rival.
    refreshCombatArrow() {

        if (!this.combatArrow?.active) {
            return;
        }

        this.combatArrow.setFlipX(combatLeader(this.gameState) !== this.player1);
    }

    handleEndTurn() {

        if (this.combatAnimating || this.gameState.gameOver) {
            return;
        }

        if (!this.canActNow()) {
            return;
        }

        if (this.gameState.currentPlayer?.pendingDevour) {
            this.checkPendingDevour();
            return;
        }

        if (this.gameState.currentPlayer?.pendingSearch || this.gameState.currentPlayer?.pendingRecover) {
            this.checkPendingSearch();
            return;
        }

        this.runEndTurn();
    }

    // remote = null: yo termino mi turno. remote = mensaje: el rival terminó el suyo.
    runEndTurn(remote = null) {

        this.cancelSacrificeMode();

        // Cerrar ventanas que dependen del jugador activo.
        this.closeAllPopups();

        this.clearHandSelection();
        this.hideCardPreview();

        // En local se esconde la mano al pasar el dispositivo; en online no.
        if (!this.online) {
            this.handContainer?.setVisible(false);
        }

        // Guardar el estado visual del tablero ANTES de resolver la ronda.
        const snapshot = this.captureCombatSnapshot();

        const { combatResult, roundEndResult, roundResult, roundEnded, gameOver, winner, turnEndEvents } =
            this.act({ type: "endTurn" }, remote ? { remote: true, message: remote } : {});

        const finish = () => {
            this.combatAnimating = false;
            this.buildBoard();

            if (gameOver) {
                this.showVictoryScreen(winner);
                return;
            }

            // Entrega de Combustible de esta ronda (cada 3 rondas).
            const fuel = (roundResult?.gasoline ?? []).filter(entry => entry.amount > 0);

            if (fuel.length === 2) {
                this.showFloatingMessage("+1 Combustible para ambos jugadores", "#ffb15c");
            } else if (fuel.length === 1) {
                const receiver = this.gameState.players.find(player => player.id === fuel[0].playerId);
                this.showFloatingMessage(`+1 Combustible para ${this.getPlayerName(receiver)}`, "#ffb15c");
            }

            if (this.online) {
                // Si ahora me toca a mí, mis cartas robadas se animan.
                this.playDrawAnimation()
                    .then(() => this.showTurnReveal())
                    .catch(error => console.error(error));
            } else {
                this.showTurnCurtain(() =>
                    this.playDrawAnimation()
                        .then(() => this.showTurnReveal())
                        .catch(error => console.error(error))
                );
            }

            // Lo que el rival hizo mientras se animaba.
            this.processRemoteQueue();
        };

        // Producción extra de habilidades (ID 3).
        const abilityProduction = (roundResult?.production ?? [])
            .flatMap(entry => entry.abilityEvents ?? []);

        const hasProduction = roundEnded &&
            (snapshot.producers.length > 0 || abilityProduction.length > 0);
        
        const hasCombat = combatResult?.success === true;
        const hasTurnEnd = (turnEndEvents ?? []).length > 0;
        const hasRoundEnd = roundEnded && roundEndResult && (
            roundEndResult.abilityEvents.length > 0 ||
            roundEndResult.defeatedCreatures.length > 0
        );
        const penalties = roundResult?.penalties ?? [];
        const hasPenalty = penalties.length > 0;

        const terrainEnd = roundResult?.terrain;
        const hasTerrainEnd = Boolean(
            roundEnded && terrainEnd?.expired && (terrainEnd.auraEvents?.length ?? 0) > 0
        );

        if (combatResult) {
            console.log(
                hasCombat ? "Combate resuelto:" : "Sin combate:",
                hasCombat ? combatResult : combatResult.message
            );
        }

        if (hasTurnEnd || hasProduction || hasCombat || hasRoundEnd || hasPenalty || hasTerrainEnd) {

            this.beginAnimationLayer();

            (async () => {
                if (hasTurnEnd) {
                    await this.playTurnEndEvents(turnEndEvents, snapshot);
                }

                if (hasProduction) {
                    await this.playProductionAnimation(snapshot, abilityProduction);
                }

                if (hasCombat) {
                    await this.playPromotionAnimation(combatResult, snapshot);
                    await this.playCombatAnimation(combatResult, snapshot);
                }

                if (hasRoundEnd) {
                    await this.playRoundEndAnimation(roundEndResult, snapshot);
                }

                if (hasPenalty) {
                    await this.playCardLossPenalty(penalties);
                }

                if (hasTerrainEnd) {
                    await this.playTerrainExpiry(terrainEnd, snapshot);
                }
            })()
                .catch(error => console.error("Error en la animación:", error))
                .finally(finish);

            return;
        }

        finish();
    }

    // --------------------------------------------------
    // ANIMACIÓN DE COMBATE
    // --------------------------------------------------

    wait(ms) {

        if (this.skipCombat) {
            return Promise.resolve();
        }

        return new Promise(resolve => this.time.delayedCall(ms, resolve));
    }

    tweenAsync(config) {

        return new Promise(resolve => {
            this.tweens.add({ ...config, onComplete: () => resolve() });
        });
    }

    // Guardar la posición de cada carta y los valores previos al combate.
    captureCombatSnapshot() {
        const players = [this.player1, this.player2];
        const cards = new Map();
        const base = new Map();
        const producers = [];

        for (const player of players) {
            for (const key of ["battlefieldVisual", "productionZoneVisual", "toolbeltVisual"]) {
                for (const child of player[key]?.list ?? []) {

                    const data = child.creatureRef ?? child.itemRef;

                    if (!data) {
                        continue;
                    }

                    // Solo las criaturas participan en el combate.
                    if (child.creatureRef) {
                        cards.set(child.creatureRef, child);
                        base.set(child.creatureRef, {
                            x: child.x,
                            y: child.y,
                            scale: child.scaleX
                        });
                    }

                    const resources = this.getCardProduction(data, player);

                    if (resources.length > 0) {
                        producers.push({
                            x: child.x,
                            y: child.y,
                            resources
                        });
                    }
                }
            }
        }

        return {
            cards,
            base,
            producers,
            playerHealth: new Map(players.map(p => [p, p.health])),
            graveyard: new Map(players.map(p => [p, p.graveyard.length]))
        };
    }

    // Recursos que produce una carta (criatura: arreglo; herramienta: objeto).
    getCardProduction(data, owner) {

        const creatureProduction = Array.isArray(data.production)
            ? getCreatureProduction(data, owner)
            : null;

        return PRODUCTION_RESOURCES
            .map(([key, image], index) => ({
                image,
                amount: Number(
                    creatureProduction
                        ? creatureProduction[index]
                        : data.production?.[key]
                ) || 0
            }))
            .filter(resource => resource.amount > 0);
    }

    // Posición en pantalla de una criatura o de la salud de un jugador.
    getCombatPosition(endpoint, snapshot) {

        if (endpoint.player) {
            const hud = endpoint.player === this.player1
                ? this.player1HealthText
                : this.player2HealthText;

            return { x: hud.x + 8, y: hud.y + 9 };
        }

        const base = snapshot.base.get(endpoint.creature);

        return base
            ? { x: base.x, y: base.y }
            : { x: 800, y: 450 };
    }

    // Convertir el resultado del combate en enfrentamientos que se
    // reproducen uno por uno. Los golpes recíprocos se unen en uno solo.
    buildCombatEvents(result) {

        const byId = id => this.gameState.players.find(p => p.id === id);
        const { attacks, counterattacks = [], retaliations = [], reflections = [], spills = [] } = result;

        const used = new Set();
        const events = [];

        const attackHit = attack => ({
            from: { creature: attack.attacker },
            to: attack.targetType === "player"
                ? { player: attack.target }
                : { creature: attack.target },
            damage: attack.damage,
            piercesArmor: attack.piercesArmor,
            owner: byId(attack.attackerPlayer),
            isAttack: true
        });

        const spillHits = attacker => spills
            .filter(spill => spill.attacker === attacker)
            .map(spill => ({
                from: { creature: spill.attacker },
                to: spill.targetType === "player" ? { player: spill.target } : { creature: spill.target },
                damage: spill.damage,
                piercesArmor: spill.piercesArmor,
                owner: byId(spill.attackerPlayer),
                isSpill: true
            }));

        attacks.forEach((attack, index) => {

            if (used.has(index)) {
                return;
            }

            used.add(index);

            const hits = [attackHit(attack)];

            // La criatura de Producción devuelve el golpe.
            if (attack.targetType === "productionZone") {

                const counter = counterattacks.find(c =>
                    c.defender === attack.target &&
                    c.target === attack.attacker
                );

                if (counter) {
                    hits.push({
                        from: { creature: counter.defender },
                        to: { creature: counter.target },
                        damage: counter.damage,
                        piercesArmor: counter.piercesArmor,
                        owner: byId(counter.defenderPlayer),
                        isCounter: true
                    });
                }
            }

            // El jugador responde con sus herramientas.
            if (attack.targetType === "player") {

                const retaliation = retaliations.find(r =>
                    r.target === attack.attacker &&
                    r.defenderPlayer === attack.target.id
                );

                if (retaliation) {
                    hits.push({
                        from: { player: attack.target },
                        to: { creature: retaliation.target },
                        damage: retaliation.damage,
                        owner: attack.target
                    });
                }
            }

            // Dos criaturas del Campo de Batalla que se atacan entre sí.
            if (attack.targetType === "battlefield") {

                const reverse = attacks.findIndex((other, k) =>
                    !used.has(k) &&
                    other.attacker === attack.target &&
                    other.target === attack.attacker
                );

                if (reverse !== -1) {
                    used.add(reverse);
                    hits.push(attackHit(attacks[reverse]));
                    hits.push(...spillHits(attacks[reverse].attacker));
                }
            }

            // Daño que el objetivo devuelve a quien lo atacó.
            if (attack.targetType !== "player") {

                const reflection = reflections.find(r =>
                    r.defender === attack.target &&
                    r.target === attack.attacker
                );

                if (reflection) {
                    hits.push({
                        from: { creature: reflection.defender },
                        to: { creature: reflection.target },
                        damage: reflection.damage,
                        piercesArmor: reflection.piercesArmor,
                        owner: byId(reflection.defenderPlayer)
                    });
                }
            }

            hits.push(...spillHits(attack.attacker));

            events.push({ hits });
        });

        return events;
    }

    // Línea de luz que se extiende de una carta a su objetivo.
    createCombatLine(from, to, color, side) {

        const graphics = this.add.graphics().setDepth(2500);

        // Pequeño desplazamiento para que dos líneas entre las mismas
        // cartas no se encimen.
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy) || 1;
        const offsetX = (-dy / length) * 6 * side;
        const offsetY = (dx / length) * 6 * side;

        const start = { x: from.x + offsetX, y: from.y + offsetY };
        const end = { x: to.x + offsetX, y: to.y + offsetY };

        return {
            graphics,
            render: (progress) => {

                const x = start.x + (end.x - start.x) * progress;
                const y = start.y + (end.y - start.y) * progress;

                graphics.clear();

                graphics.lineStyle(12, color, 0.15);
                graphics.lineBetween(start.x, start.y, x, y);

                graphics.lineStyle(5, color, 0.4);
                graphics.lineBetween(start.x, start.y, x, y);

                graphics.lineStyle(2, 0xffffff, 0.95);
                graphics.lineBetween(start.x, start.y, x, y);

                graphics.fillStyle(0xffffff, 1);
                graphics.fillCircle(x, y, 4);
            }
        };
    }

    // Las criaturas de Producción se deslizan al Campo de Batalla.
    async playPromotionAnimation(result, snapshot) {

        const moved = result.movedCreatures ?? [];

        if (moved.length === 0) {
            return;
        }

        // await this.showBanner("¡REFUERZOS!");

        const movements = moved.map(({ playerId, creature, slot }) => {

            const card = snapshot.cards.get(creature);
            const base = snapshot.base.get(creature);

            if (!card || !base) {
                return Promise.resolve();
            }

            const owner = this.gameState.players.find(p => p.id === playerId);

            // La fila del rival se dibuja en espejo.
            const displaySlot = owner === this.player2 ? 2 - slot : slot;

            const target = {
                x: laneX(displaySlot),
                y: owner === this.player1 ? 510 : 390
            };

            card.parentContainer?.bringToTop(card);

            // El combate parte desde la nueva posición.
            snapshot.base.set(creature, { ...base, x: target.x, y: target.y });

            return this.tweenAsync({
                targets: card,
                x: target.x,
                y: target.y,
                duration: this.skipCombat ? 0 : 600,
                ease: "Cubic.easeInOut"
            });
        });

        await Promise.all(movements);
        for (const event of (result.abilityEvents ?? [])) {
            if (event.type === "stats" && event.trigger === "aura" && !event.cause) {
                this.showStatsEvent(event, snapshot);
            }
        }
        await this.wait(300);
    }

    async playCombatAnimation(result, snapshot) {
        snapshot.events = result.abilityEvents ?? [];
        // Armadura que le queda a cada criatura durante la animación.
        snapshot.armorLeft = new Map(result.armorBefore ?? []);

        const graveyardCount = new Map(snapshot.graveyard);

        // Efectos del Terreno al inicio del combate (y las criaturas que caen por ellos).
        await this.playTerrainStart(result, snapshot, graveyardCount);

        // await this.showBanner("¡COMBATE!");

        await this.playTransformEvents(result.abilityEvents ?? [], "onCombatStart", snapshot);
        await this.playCostAbilities(result.abilityEvents ?? [], "onCombatStart", snapshot);
        await this.playSummonEvents(result.abilityEvents ?? [], "onCombatStart", snapshot);

        // Estados aplicados al inicio del combate (ID 85).
        let startStatuses = false;

        for (const ability of (result.abilityEvents ?? [])) {
            if (ability.type === "status" && ability.trigger === "onCombatStart") {
                this.showStatusEvent(ability, snapshot);
                startStatuses = true;
            }
        }

        if (startStatuses) {
            await this.wait(800);
        }

        await this.playCostAbilities(result.abilityEvents ?? [], "onBeforeAttack", snapshot);

        // Estados aplicados antes de atacar (ID 80).
        for (const ability of (result.abilityEvents ?? [])) {

            if (ability.type === "status" && ability.trigger === "onBeforeAttack") {
                this.showStatusEvent(ability, snapshot);
                await this.wait(500);
            }
        }

        const events = this.buildCombatEvents(result);

        // 1. Todas las líneas de luz apuntan a su objetivo.
        const lines = [];

        for (const event of events) {
            for (const hit of event.hits) {

                if (!hit.isAttack) {
                    continue;
                }

                const isBottom = hit.owner === this.player1;

                hit.line = this.createCombatLine(
                    this.getCombatPosition(hit.from, snapshot),
                    this.getCombatPosition(hit.to, snapshot),
                    isBottom ? 0x5ee6ff : 0xffb347,
                    isBottom ? 1 : -1
                );

                lines.push(hit.line);
            }
        }

        const progress = { value: 0 };

        await this.tweenAsync({
            targets: progress,
            value: 1,
            duration: 600,
            onUpdate: () => lines.forEach(line => line.render(progress.value))
        });

        await this.wait(300);

        // Cada criatura se retira tras su último enfrentamiento.
        const lastEvent = new Map();

        events.forEach((event, index) => {
            for (const hit of event.hits) {
                for (const endpoint of [hit.from, hit.to]) {
                    if (endpoint.creature) {
                        lastEvent.set(endpoint.creature, index);
                    }
                }
            }
        });

        const defeated = result.defeatedCreatures ?? [];
        const killed = new Set();
        const healthShown = new Map(snapshot.playerHealth);
        const playedOverflows = new Set();
        const playedAdrenaline = new Set();

        // Habilidades "al golpear / al ser golpeado" ya mostradas.
        const shownHitAbilities = new Set();

        // ¿Este golpe fue el que activó esta habilidad? Se compara la pareja exacta.
        const hitActivated = (ability, hit) => {

            if (!hit.isAttack && !hit.isCounter) {
                return false;
            }

            const striker = hit.from.creature;
            const struck = hit.to.creature ?? hit.to.player;

            // "onHit" (antes del daño) y "onHitResolved" (después, ID 52) salen con el mismo golpe.
            const isHitTrigger = ability.trigger === "onHit" || ability.trigger === "onHitResolved";

            // ID 103: el contador robado sale con el golpe de quien lo robó.
            if (isHitTrigger && ability.stolenBy) {
                return ability.stolenBy === striker && ability.creature === struck;
            }

            // Reacciones a una ganancia de contador (ID 99): salen con el golpe de quien la ganó.
            if (ability.reaction && isHitTrigger) {
                return ability.cause === striker;
            }

            if (isHitTrigger) {

                // Estado: source = quien golpea, creature = quien lo recibe.
                // Producción o mejora: creature = quien golpea, victim = a quien golpea.
                const isStatus = ability.type === "status";
                const carrier = isStatus ? ability.source : ability.creature;
                const victim = isStatus ? ability.creature : ability.victim;

                return carrier === striker &&
                    (victim === undefined || victim === struck || victim === carrier);
            }

            if (ability.trigger === "onHitBy") {
                // source = quien fue golpeada; creature = el agresor que recibe el estado
                // (o ella misma si se lo aplica, ID 112).
                return ability.source === struck &&
                    (ability.creature === striker || ability.creature === struck);
            }

            return false;
        };

        // 2. Los enfrentamientos, uno por uno.
        for (let i = 0; i < events.length; i++) {

            if (this.skipCombat) {
                break;
            }

            const event = events[i];

            // Resaltar solo las líneas del enfrentamiento actual.
            for (const other of events) {
                for (const hit of other.hits) {
                    hit.line?.graphics.setAlpha(other === event ? 1 : 0.25);
                }
            }

            await this.playCombatEvent(event, snapshot, healthShown);

            // Habilidades "al golpear" y "al ser golpeado" activadas por los golpes
            // de este enfrentamiento (contraataques incluidos).
            for (const ability of (result.abilityEvents ?? [])) {

                if (shownHitAbilities.has(ability)) {
                    continue;
                }

                if (!event.hits.some(hit => hitActivated(ability, hit))) {
                    continue;
                }

                shownHitAbilities.add(ability);

                if (ability.type === "status") {
                    this.showStatusEvent(ability, snapshot);
                } else {
                    this.showAbilityEvent(ability, snapshot);
                }
            }

            // Estados aplicados por los golpes de este enfrentamiento.
            for (const ability of (result.abilityEvents ?? [])) {

                if (shownHitAbilities.has(ability)) {
                    continue;
                }

                if (!event.hits.some(hit => hitActivated(ability, hit))) {
                    continue;
                }

                shownHitAbilities.add(ability);

                if (ability.type === "status") {
                    this.showStatusEvent(ability, snapshot);
                } else {
                    this.showAbilityEvent(ability, snapshot);
                }
            }

            // Apagar sus líneas.
            for (const hit of event.hits) {

                if (hit.line) {
                    const graphics = hit.line.graphics;
                    this.tweens.add({
                        targets: graphics,
                        alpha: 0,
                        duration: 200,
                        onComplete: () => graphics.destroy()
                    });
                }
            }

            // Cartas derrotadas en este enfrentamiento.
            const dying = defeated.filter(d =>
                d.cause !== "overkill" &&
                d.cause !== "adrenaline" &&
                !killed.has(d.creature) &&
                lastEvent.get(d.creature) === i
            );

            dying.forEach(d => killed.add(d.creature));

            // Habilidades "al retirarse": se muestran mientras la carta cae.
            for (const ability of (result.abilityEvents ?? [])) {

                if (
                    ability.trigger === "onDeath" &&
                    dying.some(d => d.creature === ability.creature)
                ) {
                    this.showAbilityGains(ability, snapshot);
                }
            }

            await Promise.all(
                dying.map(d => this.playDefeat(d, snapshot, graveyardCount))
            );

            this.showDeathBoosts(
                result.abilityEvents ?? [],
                dying.map(d => d.creature),
                snapshot
            );

            for (const event of (result.abilityEvents ?? [])) {
                if (
                    event.type === "stats" && event.trigger === "aura" &&
                    dying.some(d => d.creature === event.cause)
                ) {
                    this.showStatsEvent(event, snapshot);
                }
            }

            // Habilidades "al derrotar" de las víctimas que caen ahora.
            for (const ability of (result.abilityEvents ?? [])) {

                if (
                    ability.trigger === "onKill" &&
                    dying.some(d => d.creature === ability.victim)
                ) {
                    this.showAbilityEvent(ability, snapshot);
                }
            }

            // Lo que deja una carta al ser derrotada: estados (ID 17, 73) o recorte de Ataque (ID 69).
            for (const ability of (result.abilityEvents ?? [])) {

                if (
                    ability.trigger === "onKilledBy" &&
                    dying.some(d => d.creature === ability.source)
                ) {
                    if (ability.type === "status") {
                        this.showStatusEvent(ability, snapshot);
                    } else if (ability.type === "stats") {
                        this.showStatsEvent(ability, snapshot);
                    }
                }
            }

            // Si alguna cayó con daño sobrante, se muestra ahora
            // y no al final del combate.
            if (dying.length > 0) {
                await this.playOverflowAnimation(
                    result, snapshot, healthShown, graveyardCount,
                    dying.map(d => d.creature), playedOverflows
                );
            }

            if (dying.length > 0) {
                await this.playAdrenalineHits(
                    result, snapshot, graveyardCount,
                    dying.map(d => d.creature), playedAdrenaline
                );
            }
        }

        // Daño sobrante que traspasa a la carta de detrás o al jugador.
        await this.playOverflowAnimation(result, snapshot, healthShown, graveyardCount, null, playedOverflows);
        // Adrenalina de las que cayeron por daño sobrante (y cualquier otra que falte).
        await this.playAdrenalineHits(result, snapshot, graveyardCount, null, playedAdrenaline);

        if (!this.skipCombat) {
            await this.wait(300);
        }

        // Las mejoras temporales se van al terminar el combate.
        const expired = (result.abilityEvents ?? []).filter(
            e => e.type === "stats" && e.trigger === "temporaryEnd"
        );

        if (expired.length > 0 && !this.skipCombat) {

            for (const event of expired) {
                this.showStatsEvent(event, snapshot);
            }

            await this.wait(900);
        }

        // ID 110: contadores por daño recibido en combate.
        const damagedEvents = (result.abilityEvents ?? []).filter(
            e => (e.trigger === "onDamaged" || e.trigger === "onAllyDamaged") && e.damageSource === "combat"
        );

        if (damagedEvents.length > 0 && !this.skipCombat) {

            for (const event of damagedEvents) {
                if (event.type === "counter") {
                    this.showCounterEvent(event, snapshot);
                } else if (event.type === "stats") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(900);
        }

        const ticks = (result.statusEvents ?? []).filter(e => e.action === "tick");

        if (ticks.length > 0 && !this.skipCombat) {

            for (const event of ticks) {
                this.showStatusEvent(event, snapshot);
            }

            // ID 31: reacción de las rivales al Sangrado.
            for (const event of (result.abilityEvents ?? [])) {

                if (event.trigger !== "onRivalBleedTick") {
                    continue;
                }

                if (event.type === "stats") {
                    this.showStatsEvent(event, snapshot);
                } else if (event.type === "counter") {
                    this.showCounterEvent(event, snapshot);
                }
            }

            // ID 110: contadores por daño de estados.
            for (const event of (result.abilityEvents ?? [])) {

                if ((event.trigger === "onDamaged" || event.trigger === "onAllyDamaged") && event.damageSource === "status") {
                    if (event.type === "counter") {
                        this.showCounterEvent(event, snapshot);
                    } else if (event.type === "stats") {
                        this.showStatsEvent(event, snapshot);
                    }
                }
            }

            await this.wait(900);
        }

        // Criaturas que cayeron por Quemadura o Veneno.
        const statusDefeated = result.statusDefeated ?? [];

        if (statusDefeated.length > 0 && !this.skipCombat) {

            const allEvents = result.abilityEvents ?? [];

            for (const defeat of statusDefeated) {

                for (const ability of allEvents) {
                    if (ability.trigger === "onDeath" && ability.creature === defeat.creature) {
                        this.showAbilityGains(ability, snapshot);
                    }
                }

                await this.playDefeat(defeat, snapshot, graveyardCount);

                this.showDeathBoosts(allEvents, [defeat.creature], snapshot);

                for (const event of allEvents) {
                    if (event.type === "stats" && event.trigger === "aura" && event.cause === defeat.creature) {
                        this.showStatsEvent(event, snapshot);
                    }
                }
            }
        }

        // Criaturas que evitaron caer.
        for (const event of (result.abilityEvents ?? [])) {

            if (event.type === "saved" && !this.skipCombat) {
                this.showSavedEvent(event, snapshot);
                await this.wait(700);
            }
        }

        await this.playSummonEvents(
            (result.abilityEvents ?? []).filter(e => e.phase !== "terrain"),
            "succession",
            snapshot
        );

        // Habilidades "al terminar el combate" (ID 110 y 111).
        const endEvents = (result.abilityEvents ?? []).filter(e => e.trigger === "onCombatEnd");

        if (endEvents.length > 0 && !this.skipCombat) {

            for (const event of endEvents) {
                if (event.type === "counter") {
                    this.showCounterEvent(event, snapshot);
                } else if (event.type === "stats") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(900);
        }

        // ID 123 y 124: transformaciones por Salud.
        await this.playTransformEvents(result.abilityEvents ?? [], "onHealthChange", snapshot);

        // Bonos pasivos que cambiaron durante el combate.
        await this.playPassiveEvents(result.abilityEvents ?? [], snapshot);

        // Los objetos de la animación se destruyen al redibujar el tablero.
    }

    // Destello sobre la carta de Terreno.
    pulseTerrain() {

        const glow = this.add.rectangle(TERRAIN_X, TERRAIN_Y, 66, 90, 0x7CFC90, 0.5)
            .setDepth(2550);

        this.tweens.add({
            targets: glow,
            alpha: 0,
            scale: 1.5,
            duration: 800,
            onComplete: () => glow.destroy()
        });
    }

    // Efectos del Terreno al inicio del combate: cambios de Salud y criaturas que caen.
    async playTerrainStart(result, snapshot, graveyardCount) {

        const allEvents = result.abilityEvents ?? [];
        const events = allEvents.filter(event => event.trigger === "terrain");
        const defeated = result.terrainDefeated ?? [];

        if (events.length === 0 && defeated.length === 0) {
            return;
        }

        this.pulseTerrain();

        for (const event of events) {
            if (event.type === "stats") {
                this.showStatsEvent(event, snapshot);
            } else if (event.type === "counter") {
                this.showCounterEvent(event, snapshot);
            }
        }

        await this.wait(1000);

        for (const defeat of defeated) {

            for (const ability of allEvents) {
                if (ability.trigger === "onDeath" && ability.creature === defeat.creature) {
                    this.showAbilityGains(ability, snapshot);
                }
            }

            await this.playDefeat(defeat, snapshot, graveyardCount);

            this.showDeathBoosts(allEvents, [defeat.creature], snapshot);

            for (const event of allEvents) {
                if (event.type === "stats" && event.trigger === "aura" && event.cause === defeat.creature) {
                    this.showStatsEvent(event, snapshot);
                }
            }
        }

        await this.playSummonEvents(allEvents.filter(e => e.phase === "terrain"), "succession", snapshot);

        await this.wait(300);
    }

    // El Terreno terminó: se muestran los bonos de aura que se retiran.
    async playTerrainExpiry(terrain, snapshot) {

        this.showFloatingMessage(`${terrain.card.name} terminó.`, "#facc15");

        const events = terrain.auraEvents ?? [];

        // Transformaciones por el fin del Terreno (ID 84 -> Anomalocaris).
        await this.playTransformEvents(events, "onTerrainChange", snapshot);

        for (const event of events) {
            // Las mejoras de las transformaciones ya se mostraron arriba.
            if (event.type === "stats" && event.trigger !== "transform") {
                this.showStatsEvent(event, snapshot);
            }
        }

        await this.wait(1000);
    }

    async playCombatEvent(event, snapshot, healthShown) {

        // 1. Embestida hacia el objetivo.
        const lunged = [];
        const lunges = [];

        for (const hit of event.hits) {

            if (!hit.from.creature || hit.isSpill) {
                continue;
            }

            const card = snapshot.cards.get(hit.from.creature);
            const base = snapshot.base.get(hit.from.creature);

            if (!card || !base) {
                continue;
            }

            const target = this.getCombatPosition(hit.to, snapshot);
            const dx = target.x - base.x;
            const dy = target.y - base.y;
            const distance = Math.hypot(dx, dy) || 1;
            const move = Math.min(distance * 0.4, 90);

            // Se saca de su zona y se pone por encima de todo el tablero: si no,
            // los espacios vacíos de otras zonas (otro contenedor) la tapan.
            const parent = card.parentContainer;

            this.liftCard(card);

            // Mientras está levantada no debe capturar clics (quedaría sobre la capa de omitir).
            if (card.input) {
                card.input.enabled = false;
            }

            lunged.push({ card, base, parent });

            lunges.push(this.tweenAsync({
                targets: card,
                x: base.x + (dx / distance) * move,
                y: base.y + (dy / distance) * move,
                scale: base.scale * 1.15,
                duration: 170,
                ease: "Quad.easeIn"
            }));
        }

        await Promise.all(lunges);

        // 2. Impacto: chispa, daño, sacudida y destello.
        const impacts = [];

        for (const hit of event.hits) {

            const position = this.getCombatPosition(hit.to, snapshot);

            this.spawnImpactSpark(position.x, position.y);
            this.showFloatingDamage(position.x, position.y - 30, hit.damage);

            // Contraataques y respuestas: línea breve de luz.
            if (!hit.isAttack) {
                this.flashCombatLine(
                    this.getCombatPosition(hit.from, snapshot),
                    position,
                    hit.owner === this.player1 ? 0x5ee6ff : 0xffb347
                );
            }

            // El jugador que responde también "reacciona".
            if (hit.from.player) {
                const hud = hit.from.player === this.player1
                    ? this.player1HealthText
                    : this.player2HealthText;

                impacts.push(this.tweenAsync({
                    targets: hud,
                    scale: 1.5,
                    duration: 120,
                    yoyo: true
                }));
            }

            if (hit.to.creature) {

                const card = snapshot.cards.get(hit.to.creature);

                if (card) {
                    this.flashRed(card.x, card.y, 62, 86);
                    impacts.push(this.shakeObject(card));

                    // La Salud de la carta baja con el golpe.
                    // La Armadura absorbe primero; solo el resto baja la Salud.
                    const armorLeft = snapshot.armorLeft?.get(hit.to.creature) ?? 0;
                    const absorbed = hit.piercesArmor ? 0 : Math.min(armorLeft, hit.damage);

                    if (absorbed > 0) {
                        snapshot.armorLeft.set(hit.to.creature, armorLeft - absorbed);
                        this.showStatChange(position.x, position.y, -absorbed, "Armadura");
                        this.bumpCardArmor(snapshot, hit.to.creature, -absorbed);
                    }

                    if (hit.damage - absorbed > 0) {
                        this.bumpCardStat(snapshot, hit.to.creature, "health", -(hit.damage - absorbed));
                    }
                }

            } else {

                const player = hit.to.player;

                const hud = player === this.player1
                    ? this.player1HealthText
                    : this.player2HealthText;

                const shown = Math.max(
                    0,
                    (healthShown.get(player) ?? player.health) - hit.damage
                );

                healthShown.set(player, shown);
                hud.setText(shown);

                this.flashRed(position.x, position.y, 70, 40);
                impacts.push(this.shakeObject(hud));
            }
        }

        await Promise.all(impacts);

        // 3. Las cartas regresan a su lugar.
        await Promise.all(lunged.map(({ card, base }) =>
            this.tweenAsync({
                targets: card,
                x: base.x,
                y: base.y,
                scale: base.scale,
                duration: 170,
                ease: "Quad.easeOut"
            })
        ));

        // Cada carta vuelve a su zona.
        for (const { card, parent } of lunged) {

            if (!card.active) {
                continue;
            }

            parent?.add(card);

            if (card.input) {
                card.input.enabled = true;
            }
        }

        await this.wait(120);
    }

    // Una carta cayó: animación de baja y, si invocó algo al caer (ID 104), su aparición.
    async playDefeat(defeat, snapshot, graveyardCount) {
        await this.playDefeatCard(defeat, snapshot, graveyardCount);
        await this.playDeathSummons(defeat, snapshot);
    }

    async playDeathSummons(defeat, snapshot) {

        const events = snapshot.events ?? [];
        snapshot.summonsPlayed ??= new Set();

        // ID 109: Terreno colocado al caer.
        for (const event of events) {

            if (event.type !== "terrain" || event.trigger !== "onDeath" ||
                event.source !== defeat.creature || snapshot.summonsPlayed.has(event)) {
                continue;
            }

            snapshot.summonsPlayed.add(event);

            this.drawTerrainSlot();
            this.pulseTerrain();
            this.showFloatingMessage(`${event.card.name} entró al espacio de Terreno.`, "#facc15");
            await this.wait(700);

            // ID 83 y 84: el Terreno recién colocado transforma criaturas (la 117 reacciona a eso).
            // Se reproducen una sola vez, con sus mejoras.
            const transforms = events.filter(other =>
                other.type === "transform" &&
                other.trigger === "onTerrainChange" &&
                !snapshot.summonsPlayed.has(other)
            );

            if (transforms.length > 0) {

                transforms.forEach(other => snapshot.summonsPlayed.add(other));

                const related = events.filter(other =>
                    transforms.includes(other) ||
                    (other.type === "stats" && other.trigger === "transform" &&
                        transforms.some(transform => transform.creature === other.cause))
                );

                await this.playTransformEvents(related, "onTerrainChange", snapshot);
            }
        }

        // ID 107: una aliada copia la habilidad de la que cayó.
        for (const event of events) {

            if (event.type !== "copyAbility" || event.cause !== defeat.creature ||
                snapshot.summonsPlayed.has(event)) {
                continue;
            }

            snapshot.summonsPlayed.add(event);

            snapshot.cards.get(event.creature)?.abilityLabel
                ?.setText(event.abilityText?.trim() || "Sin habilidad.");

            this.showFloatingMessage(
                `${event.creature.name} copió la habilidad de ${event.from.name}.`,
                "#facc15"
            );
            await this.wait(700);
        }

        // ID 121 y 122: aliadas que reaccionan a que esta carta cayó (gasto, transformación, invocación).
        const reactions = events.filter(event =>
            event.trigger === "onAllyDeath" &&
            event.cause === defeat.creature &&
            !snapshot.summonsPlayed.has(event)
        );

        if (reactions.length > 0) {

            reactions.forEach(event => snapshot.summonsPlayed.add(event));

            for (const event of reactions) {
                if (event.type === "spend") {
                    this.showAbilitySpend(event, snapshot);
                } else if (event.type === "stats") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(500);

            const transforms = reactions.filter(event => event.type === "transform");

            if (transforms.length > 0) {

                const related = events.filter(event =>
                    transforms.includes(event) ||
                    (event.trigger === "transform" && transforms.some(t => t.creature === event.cause))
                );

                await this.playTransformEvents(related, "onAllyDeath", snapshot);
            }

            const allySummons = reactions.filter(event => event.type === "summon");

            if (allySummons.length > 0) {

                const related = events.filter(event =>
                    allySummons.includes(event) || allySummons.some(summon => event.cause === summon.creature)
                );

                await this.playSummonEvents(related, "onAllyDeath", snapshot);

                // Habilidad de uso por ronda: el ícono aparece de inmediato.
                allySummons.forEach(summon => this.addAbilityDeniedIcon(snapshot.cards.get(summon.source)));
            }
        }

        // ID 104: invocaciones al caer.
        const summons = events.filter(event =>
            event.type === "summon" &&
            event.trigger === "onDeath" &&
            event.source === defeat.creature &&
            !snapshot.summonsPlayed.has(event)
        );

        if (summons.length === 0) {
            return;
        }

        summons.forEach(event => snapshot.summonsPlayed.add(event));

        const related = events.filter(event =>
            summons.includes(event) || summons.some(summon => event.cause === summon.creature)
        );

        await this.playSummonEvents(related, "onDeath", snapshot);
    }

    // La carta se voltea, muestra el reverso y viaja al cementerio.
    async playDefeatCard(defeat, snapshot, graveyardCount) {

        const card = snapshot.cards.get(defeat.creature);
        const base = snapshot.base.get(defeat.creature);

        if (!card || !base) {
            return;
        }

        // Las cartas invocadas se desvanecen: no viajan al Cementerio.
        if (defeat.creature.ghost) {
            await this.tweenAsync({ targets: card, alpha: 0, duration: this.skipCombat ? 0 : 400 });
            card.setVisible(false);
            return;
        }

        const owner = this.gameState.players.find(p => p.id === defeat.playerId);

        // 1. Voltear la carta.
        await this.tweenAsync({ targets: card, scaleX: 0, duration: 160 });
        card.setVisible(false);

        // 2. Mostrar el reverso.
        const back = this.add.image(base.x, base.y, "Reverso Carta")
            .setDepth(2570)
            .setRotation(card.rotation)
            .setDisplaySize(215 * base.scale, 300 * base.scale);

        const fullScaleX = back.scaleX;
        back.scaleX = 0;

        await this.tweenAsync({ targets: back, scaleX: fullScaleX, duration: 160 });
        await this.wait(350);

        // 3. Viajar al cementerio de su dueño.
        const graveyard = owner === this.player1
            ? { x: 1520, y: 570 }
            : { x: 80, y: 330 };

        await this.tweenAsync({
            targets: back,
            x: graveyard.x,
            y: graveyard.y,
            scaleX: 78 / back.width,
            scaleY: 112 / back.height,
            duration: 600,
            ease: "Cubic.easeInOut"
        });

        const count = (graveyardCount.get(owner) ?? 0) + 1;
        graveyardCount.set(owner, count);
        owner?.graveyardLabel?.setText(`CEMENTERIO\n${count}`);
        if (owner) this.refreshLossCounter(owner, count);

        await this.tweenAsync({ targets: back, alpha: 0, duration: 200 });
        back.destroy();
    }

    // origins: cartas cuyo sobrante se muestra ahora (y los traspasos que se
    // encadenan a partir de ellas). null = todos los que falten.
    async playOverflowAnimation(result, snapshot, healthShown, graveyardCount, origins = null, played = new Set()) {

        const overflows = result.overflows ?? [];
        const defeated = result.defeatedCreatures ?? [];
        const events = result.abilityEvents ?? [];

        const reachable = origins ? new Set(origins) : null;

        for (const overflow of overflows) {

            if (played.has(overflow)) {
                continue;
            }

            if (reachable && !reachable.has(overflow.from)) {
                continue;
            }

            played.add(overflow);

            const from = snapshot.base.get(overflow.from);

            if (!from) {
                continue;
            }

            const isPlayer = overflow.targetType === "player";

            const to = this.getCombatPosition(
                isPlayer ? { player: overflow.target } : { creature: overflow.target },
                snapshot
            );

            this.showFloatingMessage("¡Daño sobrante!", "#ff9955");
            this.flashCombatLine(from, to, 0xff5555);
            await this.wait(250);

            this.spawnImpactSpark(to.x, to.y);
            this.showFloatingDamage(to.x, to.y - 30, overflow.damage);

            if (isPlayer) {

                const hud = overflow.target === this.player1
                    ? this.player1HealthText
                    : this.player2HealthText;

                const shown = Math.max(
                    0,
                    (healthShown.get(overflow.target) ?? overflow.target.health) - overflow.damage
                );

                healthShown.set(overflow.target, shown);
                hud.setText(shown);

                this.flashRed(to.x, to.y, 70, 40);
                await this.shakeObject(hud);

            } else {

                const card = snapshot.cards.get(overflow.target);

                if (card) {
                    this.flashRed(card.x, card.y, 62, 86);
                    const absorbed = overflow.armorAbsorbed ?? 0;

                    if (absorbed > 0) {
                        this.showStatChange(to.x, to.y, -absorbed, "Armadura");
                        this.bumpCardArmor(snapshot, overflow.target, -absorbed);
                    }

                    this.bumpCardStat(snapshot, overflow.target, "health", -(overflow.damage - absorbed));
                    await this.shakeObject(card);
                }
            }

            // Si el sobrante la derrotó, cae como cualquier otra carta
            // y su propio sobrante (si lo hay) se encadena.
            const defeat = defeated.find(d =>
                d.cause === "overkill" && d.creature === overflow.target
            );

            if (defeat) {

                reachable?.add(defeat.creature);

                for (const ability of events) {
                    if (ability.trigger === "onDeath" && ability.creature === defeat.creature) {
                        this.showAbilityGains(ability, snapshot);
                    }
                }

                await this.playDefeat(defeat, snapshot, graveyardCount);

                this.showDeathBoosts(events, [defeat.creature], snapshot);

                for (const event of events) {
                    if (event.type === "stats" && event.trigger === "aura" && event.cause === defeat.creature) {
                        this.showStatsEvent(event, snapshot);
                    }
                }

                for (const ability of events) {

                    if (ability.trigger === "onKill" && ability.victim === defeat.creature) {
                        this.showAbilityEvent(ability, snapshot);
                    }

                    if (ability.trigger === "onKilledBy" && ability.source === defeat.creature) {

                        if (ability.type === "status") {
                            this.showStatusEvent(ability, snapshot);
                        } else if (ability.type === "stats") {
                            this.showStatsEvent(ability, snapshot);
                        }
                    }
                }
            }

            await this.wait(300);
        }
    }

    // --- Efectos pequeños ---

    shakeObject(object) {

        return this.tweenAsync({
            targets: object,
            x: object.x + 6,
            duration: 45,
            yoyo: true,
            repeat: 5
        });
    }

    flashRed(x, y, width, height) {

        const flash = this.add.rectangle(x, y, width, height, 0xff3b3b, 0.55)
            .setDepth(2550);

        this.tweens.add({
            targets: flash,
            alpha: 0,
            duration: 380,
            onComplete: () => flash.destroy()
        });
    }

    spawnImpactSpark(x, y) {

        const spark = this.add.circle(x, y, 8, 0xffffff, 0.9).setDepth(2550);

        this.tweens.add({
            targets: spark,
            scale: 4,
            alpha: 0,
            duration: 300,
            onComplete: () => spark.destroy()
        });
    }

    showFloatingDamage(x, y, damage) {

        const text = this.add.text(x, y, `-${damage}`, {
            fontSize: "24px",
            color: "#e63838",
            fontStyle: "bold",
            stroke: "#000000",
            strokeThickness: 2
        }).setOrigin(0.5).setDepth(2560);

        this.tweens.add({
            targets: text,
            y: y - 45,
            alpha: 0,
            duration: 850,
            onComplete: () => text.destroy()
        });
    }

    flashCombatLine(from, to, color) {

        const line = this.createCombatLine(from, to, color, 1);
        line.render(1);

        this.tweens.add({
            targets: line.graphics,
            alpha: 0,
            duration: 350,
            onComplete: () => line.graphics.destroy()
        });
    }

    // Capa que bloquea el tablero y permite omitir las animaciones.
    beginAnimationLayer() {
        this.closeAllPopups();

        // Durante las animaciones el aviso estorba.
        this.waitingTurnText?.setVisible(false);

        this.combatAnimating = true;
        this.skipCombat = false;

        const blocker = this.add.rectangle(
            800, 450,
            1600, 900,
            0x000000,
            0.001
        ).setDepth(2400).setInteractive();

        blocker.on("pointerdown", () => {
            // En online nadie puede adelantarse: la secuencia no se omite.
            if (!this.online) {
                this.skipCombat = true;
            }
        });

        if (!this.online) {
            this.add.text(800, 880, "Haz clic para omitir", {
                fontSize: "13px",
                color: "#94a3b8"
            }).setOrigin(0.5).setDepth(2600);
        }

        // Las zonas con cartas por encima del resto del tablero.
        for (const player of [this.player1, this.player2]) {
            player.battlefieldVisual?.setDepth(60);
            player.productionZoneVisual?.setDepth(60);
        }
    }

    async showBanner(text) {

        if (this.skipCombat) {
            return;
        }

        const banner = this.add.text(800, 450, text, {
            fontSize: "44px",
            color: "#ffffff",
            fontStyle: "bold",
            stroke: "#000000",
            strokeThickness: 3
        }).setOrigin(0.5).setDepth(2600).setAlpha(0);

        await this.tweenAsync({ targets: banner, alpha: 1, duration: 250 });
        await this.wait(350);
        await this.tweenAsync({ targets: banner, alpha: 0, duration: 250 });

        banner.destroy();
    }

    async playProductionAnimation(snapshot, abilityEvents = []) {

        if (snapshot.producers.length === 0 && abilityEvents.length === 0) {
            return;
        }

        // await this.showBanner("PRODUCCIÓN");

        for (const producer of snapshot.producers) {

            if (this.skipCombat) {
                break;
            }

            this.showProductionPopup(producer);
            await this.wait(110);
        }

        // Producción extra de habilidades (cada dos rondas, etc.).
        for (const event of abilityEvents) {

            if (this.skipCombat) {
                break;
            }

            this.showAbilityGains(event, snapshot);
            await this.wait(110);
        }

        // Los recursos ya están sumados: actualizar los paneles.
        this.refreshResourcesPanels();

        await this.wait(1100);
    }

    // Aviso flotante con el ícono y la cantidad de cada recurso.
    showProductionPopup(producer) {

        if (!producer.noGlow) {

            const glow = this.add.rectangle(
                producer.x, producer.y,
                62, 86,
                0x7CFC90,
                0.45
            ).setDepth(2550);

            this.tweens.add({
                targets: glow,
                alpha: 0,
                duration: 600,
                onComplete: () => glow.destroy()
            });
        }

        producer.resources.forEach((resource, index) => {

            const startY = producer.y - 52 - index * 26;
            const delay = index * 90;

            const popup = this.add.container(producer.x, startY)
                .setDepth(2560)
                .setScale(0.6)
                .setAlpha(0);

            // const background = this.add.rectangle(0, 0, 66, 24, 0x171923, 0.9);
                // .setStrokeStyle(1, 0x7CFC90);

            const icon = this.add.image(-20, 0, resource.image)
                .setDisplaySize(18, 18);

            const amount = this.add.text(2, 0, `+${resource.amount}`, {
                fontSize: "16px",
                color: "#7CFC90",
                fontStyle: "bold",
                stroke: "#000000",
                strokeThickness: 2
            }).setOrigin(0, 0.5);

            popup.add([icon, amount]);

            // Aparece con un pequeño rebote...
            this.tweens.add({
                targets: popup,
                scale: 1,
                alpha: 1,
                delay,
                duration: 160,
                ease: "Back.easeOut"
            });

            // ...y después sube y se desvanece.
            this.tweens.add({
                targets: popup,
                y: { from: startY, to: startY - 38 },
                alpha: { from: 1, to: 0 },
                delay: 650 + delay,
                duration: 700,
                ease: "Sine.easeIn",
                onComplete: () => popup.destroy()
            });
        });
    }

    // Avisos flotantes que siguen en pantalla. Sirven para apilar los que coinciden sobre
    // la misma carta (Salud, Ataque, Adrenalina, estados...) en vez de encimarlos.
    // Devuelve en qué posición de la pila va el aviso nuevo (0 = abajo).
    reservePopupSlot(x, y, lifetime = 1500) {

        const now = this.time.now;

        this.activePopups = (this.activePopups ?? []).filter(popup => popup.until > now);

        const slot = this.activePopups.filter(popup =>
            Math.abs(popup.x - x) < 40 && Math.abs(popup.y - y) < 45
        ).length;

        this.activePopups.push({ x, y, until: now + lifetime });

        return Math.min(slot, 5);
    }

    // "+N" / "-N" flotante con el ícono de una estadística sobre una carta.
    showStatChange(x, y, amount, iconKey) {

        const positive = amount > 0;
        const color = positive ? "#7CFC90" : "#ff5555";

        // Si ya hay avisos sobre esta carta, este va más arriba.
        const startY = y - this.reservePopupSlot(x, y) * 28;

        const popup = this.add.container(x, startY - 52)
            .setDepth(2560)
            .setAlpha(0);

        // const background = this.add.rectangle(0, 0, 66, 24, 0x171923, 0.9)
        //     .setStrokeStyle(1, positive ? 0x7CFC90 : 0xff5555);

        const icon = this.add.image(-20, 0, iconKey)
            .setDisplaySize(18, 18);

        const text = this.add.text(2, 0, `${positive ? "+" : ""}${amount}`, {
            fontSize: "16px",
            color,
            fontStyle: "bold",
            stroke: "#000000",
            strokeThickness: 2
        }).setOrigin(0, 0.5);

        popup.add([icon, text]);

        this.tweens.add({ targets: popup, alpha: 1, duration: 160 });

        this.tweens.add({
            targets: popup,
            y: startY - 90,
            alpha: 0,
            delay: 700,
            duration: 600,
            onComplete: () => popup.destroy()
        });
    }

    // Íconos de los estados y contadores a derecha e izquierda respectivamente.
    // de su ilustración. Quemadura, Veneno y los contadores llevan encima su valor.
    createStatusIcons(creature, x, y) {

        const statuses = creature.statuses;
        const counters = creature.counters;
        const elements = [];

        const statusIcons = Object.keys(STATUS_VISUALS)
            .filter(key => statuses?.[key])
            .map(key => ({
                image: STATUS_VISUALS[key].image,
                value: statuses[key],
                showValue: key === "burn" || key === "poison" || key === "bleed"
            }));

        const counterIcons = Object.keys(COUNTER_VISUALS)
            .filter(key => counters?.[key] > 0)
            .map(key => ({
                image: COUNTER_VISUALS[key].image,
                value: counters[key],
                showValue: true,
                counterKey: key
            }));

        const iconSize = 32;
        const spacing = 36;

        // Estados: del borde derecho hacia la izquierda. Contadores: del borde izquierdo hacia la derecha.
        const place = (list, side) => list.forEach(({ image, value, showValue, counterKey }, index) => {

            if (!this.textures.exists(image)) {
                return;
            }

            const iconX = side === "right"
                ? x + 95 - iconSize / 2 - index * spacing
                : x - 95 + iconSize / 2 + index * spacing;
            const iconY = y - 106 + iconSize / 2;

            const icon = this.add.image(iconX, iconY, image).setDisplaySize(iconSize, iconSize);
            icon.counterKey = counterKey;
            elements.push(icon);

            if (showValue) {

                const valueText = this.add.text(iconX, iconY, String(value), {
                    fontSize: "20px",
                    color: "#ffffff",
                    fontStyle: "bold",
                    stroke: "#000000",
                    strokeThickness: 3
                }).setOrigin(0.5);

                valueText.counterKey = counterKey;
                elements.push(valueText);
            }
        });

        place(statusIcons, "right");
        place(counterIcons, "left");

        return elements;
    }

    // Aviso flotante de un estado aplicado, inmune o que cobra daño.
    showStatusEvent(event, snapshot) {

        const base = snapshot.base.get(event.creature);
        const visual = STATUS_VISUALS[event.status];

        if (!base || !visual || !this.textures.exists(visual.image)) {
            return;
        }

        if (event.action === "tick") {
            const delta = event.heal ? event.amount : -event.amount;
            this.showStatChange(base.x, base.y, delta, visual.image);
            this.bumpCardStat(snapshot, event.creature, "health", delta);
            return;
        }

        if (event.action !== "apply" && event.action !== "immune" && event.action !== "cure") {
            return;
        }

        // Varios avisos sobre la misma carta se apilan (con los de Salud, Ataque y contadores).
        const stacked = this.reservePopupSlot(base.x, base.y);

        const immune = event.action === "immune";
        const cured = event.action === "cure";
        const hasValue = !immune && !cured && (event.status === "burn" || event.status === "poison" || event.status === "bleed");

        const label = immune
            ? "INMUNE"
            : cured ? `− ${visual.label}` : hasValue ? `+${event.amount}` : visual.label;

        const startY = base.y - 52 - stacked * 28;

        const popup = this.add.container(base.x, startY).setDepth(2560).setAlpha(0);

        const text = this.add.text(0, 0, label, {
            fontSize: "16px",
            color: immune ? "#cbd5e1" : cured ? "#7CFC90" : visual.color,
            fontStyle: "bold",
            stroke: "#000000",
            strokeThickness: 2
        }).setOrigin(0, 0.5);

        const total = 22 + 4 + text.width;
        const icon = this.add.image(-total / 2 + 11, 0, visual.image)
            .setDisplaySize(22, 22)
            .setAlpha(immune ? 0.5 : 1);

        text.x = icon.x + 11 + 4;

        popup.add([icon, text]);

        this.tweens.add({ targets: popup, alpha: 1, duration: 160 });

        this.tweens.add({
            targets: popup,
            y: startY - 38,
            alpha: 0,
            delay: 800,
            duration: 600,
            onComplete: () => popup.destroy()
        });
    }

    // Aviso flotante de un contador que sube o baja (amount ya lleva el signo).
    showCounterEvent(event, snapshot) {

        const base = snapshot.base.get(event.creature);
        const visual = COUNTER_VISUALS[event.counter];

        if (!base || !visual || !this.textures.exists(visual.image)) {
            return;
        }

        this.showStatChange(base.x, base.y, event.amount, visual.image);
    }

    // Golpes de adrenalina: la carta que cayó le devuelve daño a quien la derrotó.
    // carriers: las cartas cuyo golpe se muestra ahora. null = todos los que falten.
    async playAdrenalineHits(result, snapshot, graveyardCount, carriers = null, played = new Set()) {

        const reachable = carriers ? new Set(carriers) : null;
        const events = result.abilityEvents ?? [];

        for (const hit of (result.adrenalineHits ?? [])) {

            if (played.has(hit) || (reachable && !reachable.has(hit.carrier))) {
                continue;
            }

            played.add(hit);

            const base = snapshot.base.get(hit.target);

            if (!base || this.skipCombat) {
                continue;
            }

            // La carta debilitada: la Adrenalina que se consumió.
            const carrierBase = snapshot.base.get(hit.carrier);

            if (carrierBase) {
                this.showStatChange(carrierBase.x, carrierBase.y, -hit.adrenaline, COUNTER_VISUALS.adrenaline.image);
            }

            // Quien la derrotó: la Salud que pierde (ya con las reducciones de daño).
            const absorbed = hit.armorAbsorbed ?? 0;

            if (absorbed > 0) {
                this.showStatChange(base.x, base.y, -absorbed, "Armadura");
                this.bumpCardArmor(snapshot, hit.target, -absorbed);
            }

            this.showStatChange(base.x, base.y, -(hit.damage - absorbed), "Salud");
            this.bumpCardStat(snapshot, hit.target, "health", -(hit.damage - absorbed));

            await this.wait(900);

            if (!hit.defeated) {
                continue;
            }

            const defeat = (result.defeatedCreatures ?? []).find(d =>
                d.creature === hit.target && d.cause === "adrenaline"
            );

            if (!defeat) {
                continue;
            }

            for (const ability of events) {
                if (ability.trigger === "onDeath" && ability.creature === hit.target) {
                    this.showAbilityGains(ability, snapshot);
                }
            }

            await this.playDefeat(defeat, snapshot, graveyardCount);

            this.showDeathBoosts(events, [hit.target], snapshot);

            for (const event of events) {
                if (event.type === "stats" && event.trigger === "aura" && event.cause === hit.target) {
                    this.showStatsEvent(event, snapshot);
                }
            }
        }
    }

    // Efectos de fin de ronda: cambios de Salud y criaturas que caen por desgaste.
    async playRoundEndAnimation(roundEnd, snapshot) {

        const events = roundEnd.abilityEvents ?? [];
        snapshot.events = events;
        const defeated = roundEnd.defeatedCreatures ?? [];

        if (events.length === 0 && defeated.length === 0) {
            return;
        }

        // await this.showBanner("FIN DE RONDA");

        for (const ability of events) {

            if (ability.type !== "health") {
                continue;
            }

            const base = snapshot.base.get(ability.creature);

            if (base) {
                this.showStatChange(base.x, base.y, ability.amount, "Salud");
                this.bumpCardStat(snapshot, ability.creature, "health", ability.amount);
            }
        }

        await this.wait(1000);

        await this.playCostAbilities(events, "onRoundEnd", snapshot);

        const swapEvents = events.filter(event => event.type === "swap");

        if (swapEvents.length > 0) {
            // await this.showBanner("INTERCAMBIO");
        }

        for (const event of swapEvents) {

            await this.playSwapAnimation(event, snapshot);

            // Cambios de aura provocados por el intercambio (Megaraptor, etc.).
            for (const aura of events) {
                if (aura.type === "stats" && aura.trigger === "aura" && aura.cause === event.creature) {
                    this.showStatsEvent(aura, snapshot);
                }
            }
        }

        // El cementerio ya incluye estas bajas: partir de la cuenta anterior.
        const graveyardCount = new Map(
            this.gameState.players.map(player => [
                player,
                player.graveyard.length -
                    defeated.filter(d => d.playerId === player.id && !d.creature.ghost).length
            ])
        );

        for (const event of events) {

            if (event.type === "saved" && !this.skipCombat) {
                this.showSavedEvent(event, snapshot);
                await this.wait(700);
            }
        }

        for (const defeat of defeated) {

            for (const ability of events) {
                if (ability.trigger === "onDeath" && ability.creature === defeat.creature) {
                    this.showAbilityGains(ability, snapshot);
                }
            }

            await this.playDefeat(defeat, snapshot, graveyardCount);

            this.showDeathBoosts(events, [defeat.creature], snapshot);

            for (const event of events) {
                if (event.type === "stats" && event.trigger === "aura" && event.cause === defeat.creature) {
                    this.showStatsEvent(event, snapshot);
                }
            }
        }

        await this.playSummonEvents(events, "succession", snapshot);
        await this.playPassiveEvents(events, snapshot);
    }

    // Un jugador pierde 1 de vida por haber perdido muchas más cartas que el rival.
    async playCardLossPenalty(penalties) {

        await this.showBanner("BAJAS ACUMULADAS");

        for (const penalty of penalties) {

            const player = this.gameState.players.find(p => p.id === penalty.playerId);

            const hud = player === this.player1
                ? this.player1HealthText
                : this.player2HealthText;

            this.showFloatingMessage(
                penalty.reason === "total"
                    ? `${this.getPlayerName(player)} lleva ${penalty.total} cartas perdidas y pierde ${penalty.damage} de vida`
                    : `${this.getPlayerName(player)} perdió ${penalty.lost} cartas en la ronda y pierde ${penalty.damage} de vida`,
                "#ff7777"
            );

            hud.setText(Math.max(0, player.health));
            this.showFloatingDamage(hud.x + 8, hud.y - 10, penalty.damage);
            this.flashRed(hud.x + 8, hud.y + 9, 70, 40);

            await this.shakeObject(hud);
        }

        await this.wait(900);
    }

    // Ataque y Salud que debe mostrar una carta (con bonos pasivos y temporales).
    getCreatureDisplayStats(creature) {

        const owner = this.gameState?.players.find(player =>
            player.battlefield.includes(creature) ||
            player.productionZone.includes(creature)
        );

        // Fuera del tablero (mano, domesticación) no hay bonos que sumar.
        if (!owner) {
            return { attack: creature.attack, health: creature.health };
        }

        return {
            attack: effectiveAttack(creature, owner),
            health: effectiveHealth(creature, owner)
        };
    }

    // Producción que debe mostrar una carta: la real (con bonos y Terreno) si está en el tablero.
    getCreatureDisplayProduction(creature) {

        const owner = this.gameState?.players.find(player =>
            player.battlefield.includes(creature) ||
            player.productionZone.includes(creature)
        );

        if (!owner) {
            return (creature.production ?? []).map(Number);
        }

        return getCreatureProduction(creature, owner, { ignoreStun: true });
    }

    // Cambia el número que muestra una carta durante las animaciones.
    bumpCardStat(snapshot, creature, stat, amount) {

        const card = snapshot.cards.get(creature);
        const text = stat === "attack" ? card?.attackText : card?.healthText;

        if (!text?.active) {
            return;
        }

        let value = Number(text.text) + amount;

        // La Salud no se muestra por debajo de 0.
        if (stat === "health") {
            value = Math.max(0, value);
        }

        const base = stat === "attack" ? creature.baseAttack : creature.baseHealth;

        text.setText(String(value));
        text.setColor(
            base == null || value === base ? "#ffffff" : value > base ? "#7CFC90" : "#ff7777"
        );

        // Pequeño pulso para que se note el cambio.
        this.tweens.add({ targets: text, scale: 1.5, duration: 150, yoyo: true });
    }

    // Cambia la Armadura que muestra una carta durante las animaciones (amount lleva el signo).
    // Al llegar a 0 el ícono se oculta, como al redibujar la carta.
    bumpCardArmor(snapshot, creature, amount) {

        const card = snapshot.cards.get(creature);
        const text = card?.armorText;

        if (!text?.active) {
            return;
        }

        const value = Math.max(0, Number(text.text) + amount);

        text.setText(String(value));

        // Pequeño pulso para que se note el cambio.
        this.tweens.add({
            targets: text,
            scale: 1.5,
            duration: 150,
            yoyo: true,
            onComplete: () => {
                if (value === 0 && text.active) {
                    text.setVisible(false);
                    card.armorIcon?.setVisible(false);
                }
            }
        });
    }

    // Las cartas de cada carril se cruzan de lugar (si solo hay una, pasa a la otra zona).
    async playSwapAnimation(event, snapshot) {

        const moves = [];
        const duration = this.skipCombat ? 0 : 600;

        for (const swap of event.swaps) {

            const owner = this.gameState.players.find(p => p.id === swap.playerId);

            if (!owner) {
                continue;
            }

            const entries = [
                [swap.nowInBattlefield, this.getSlotPosition(owner, "battlefield", swap.lane)],
                [swap.nowInProduction, this.getSlotPosition(owner, "productionZone", swap.lane)]
            ];

            for (const [creature, target] of entries) {

                if (!creature) {
                    continue;
                }

                const card = snapshot.cards.get(creature);
                const base = snapshot.base.get(creature);

                if (!card || !base) {
                    continue;
                }

                this.liftCard(card);

                moves.push(this.tweenAsync({
                    targets: card, x: target.x, y: target.y,
                    duration, ease: "Cubic.easeInOut"
                }));

                // Las siguientes animaciones parten de la nueva posición.
                snapshot.base.set(creature, { ...base, x: target.x, y: target.y });
            }
        }

        await Promise.all(moves);
        await this.wait(300);
    }

    // Posición en pantalla de un espacio del tablero.
    getSlotPosition(owner, zone, slot) {

        const isPlayer2 = owner === this.player2;
        const displaySlot = isPlayer2 ? 2 - slot : slot;

        if (zone === "battlefield") {
            return { x: laneX(displaySlot), y: isPlayer2 ? 390 : 510 };
        }

        return { x: laneX(displaySlot), y: (isPlayer2 ? 265 : 635) + 13 };
    }

    // Redibuja el Campo de Batalla y la Zona de Producción de un jugador.
    redrawZonesOf(player) {

        const isMine = player === this.player1;

        this.drawCreatureSlots(player, 650, isMine ? 510 : 390);

        this.drawPlayerZonePanel(
            player, 800, isMine ? 635 : 265, 283, 130,
            "ZONA DE PRODUCCIÓN", player.productionZone,
            "creature", "productionZoneVisual", 3, true
        );
    }

    // ¿La acción coloca una criatura con la habilidad 71? Se pregunta ANTES de aplicarla.
    placementSwapsZones(action) {

        const player = this.gameState.currentPlayer;

        const creature = action.type === "placeTamed"
            ? player.tamingTargets[action.tamingIndex]
            : action.type === "placeFirst"
                ? player.hand[action.handIndex]
                : null;

        return Boolean(creature) && hasAbilityTemplate(creature, "swapEnemyZones");
    }

    // Colocación con la habilidad 71: las cartas del rival se cruzan de zona.
    async runPlacementSwap(result, snapshot) {

        const placer = this.gameState.currentPlayer;
        const events = result.abilityEvents ?? [];

        // Lo que no depende del rival se dibuja ya (la criatura recién colocada, la mano...).
        this.drawHand();
        this.drawPlayer2Hand();
        this.refreshResourcesPanels();
        this.drawTamingTarget(this.player1, 1360, 650);
        this.drawTamingTarget(this.player2, 240, 250);
        this.redrawZonesOf(placer);

        this.beginAnimationLayer();

        try {

            for (const event of events.filter(e => e.type === "swap")) {
                await this.playSwapAnimation(event, snapshot);
            }

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();

            // Auras y demás cambios provocados por la colocación.
            this.showStatEvents(events.filter(e => e.type !== "swap"));
            this.processRemoteQueue();
        }
    }

    // ¿El resultado trae transformaciones? (ID 83 y 84)
    hasTransformEvent(result) {
        return (result.abilityEvents ?? []).some(event => event.type === "transform");
    }

    // Colocar un Terreno que transforma criaturas: pulso del Terreno y volteo de cartas.
    async runTerrainPlacement(result, snapshot) {

        const events = result.abilityEvents ?? [];

        // Lo que no depende de las cartas del tablero se dibuja ya.
        this.drawHand();
        this.drawPlayer2Hand();
        this.refreshResourcesPanels();
        this.drawTerrainSlot();
        this.refreshGraveyards();

        this.beginAnimationLayer();

        try {

            this.pulseTerrain();
            await this.wait(600);

            await this.playTransformEvents(events, "onTerrainChange", snapshot);

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();

            // Las mejoras de las transformaciones ya se mostraron; aquí van las demás (auras).
            this.showStatEvents(events.filter(e => e.type !== "transform" && e.trigger !== "transform"));
            this.processRemoteQueue();
        }
    }

    // Mostrar los recursos ganados por una habilidad sobre su criatura.
    showAbilityGains(ability, snapshot) {

        const base = snapshot.base.get(ability.creature);

        if (!base) {
            return;
        }

        const resources = (ability.gains ?? [])
            .map(gain => ({
                image: PRODUCTION_RESOURCES.find(([key]) => key === gain.resource)?.[1],
                amount: gain.amount
            }))
            .filter(resource => resource.image);

        if (resources.length === 0) {
            return;
        }

        this.showProductionPopup({ x: base.x, y: base.y, resources });
        this.refreshResourcesPanels();
    }

    // Un evento de habilidad: estadísticas o recursos.
    showAbilityEvent(event, snapshot) {
        if (event.type === "counter") {
            this.showCounterEvent(event, snapshot);
            return;
        }

        if (event.type === "stats") {
            this.showStatsEvent(event, snapshot);
        } else {
            this.showAbilityGains(event, snapshot);
        }
    }

    // Lo que provoca una criatura al debilitarse: mejoras a las aliadas (ID 54)
    // o estados a las enemigas (ID 77).
    showDeathBoosts(events, dyingCreatures, snapshot) {

        for (const event of events) {

            if (event.trigger !== "onDeath" || !dyingCreatures.includes(event.source)) {
                continue;
            }

            if (event.type === "stats") {
                this.showStatsEvent(event, snapshot);
            } else if (event.type === "status") {
                this.showStatusEvent(event, snapshot);
            }
        }
    }

    // Recursos que gasta una habilidad: "-N" rojo con el ícono del recurso.
    showAbilitySpend(event, snapshot) {

        const base = snapshot.base.get(event.creature);

        if (!base) {
            return;
        }

        event.spent.forEach(({ resource, amount }, index) => {

            const image = resource === "gasoline"
                ? "Combustible"
                : PRODUCTION_RESOURCES.find(([key]) => key === resource)?.[1];

            if (image) {
                this.showStatChange(base.x, base.y, -amount, image);
            }
        });

        this.refreshResourcesPanels();
    }

    // Cambios pasivos (crecimiento por ronda, ser la de mayor Rareza, etc.).
    async playPassiveEvents(events, snapshot) {

        const passive = events.filter(e => e.type === "stats" && e.trigger === "passive");

        if (passive.length === 0 || this.skipCombat) {
            return;
        }

        for (const event of passive) {
            this.showStatsEvent(event, snapshot);
        }

        await this.wait(900);
    }

    // Una criatura evitó caer al Cementerio.
    showSavedEvent(event, snapshot) {

        const base = snapshot.base.get(event.creature);
        const card = snapshot.cards.get(event.creature);

        if (!base) {
            return;
        }

        // La carta vuelve a mostrar su Salud.
        if (card?.healthText?.active) {
            card.healthText
                .setText(String(this.getCreatureDisplayStats(event.creature).health))
                .setColor("#ffffff");

            this.tweens.add({ targets: card.healthText, scale: 1.5, duration: 150, yoyo: true });
        }

        // La habilidad se consumió: muestra el ícono ya, sin esperar al redibujado.
        this.addAbilityDeniedIcon(card);

        const text = this.add.text(base.x, base.y - 52, "¡RESISTE!", {
            fontSize: "16px",
            color: "#facc15",
            fontStyle: "bold",
            stroke: "#000000",
            strokeThickness: 2
        }).setOrigin(0.5).setDepth(2560);

        this.tweens.add({
            targets: text,
            y: base.y - 90,
            alpha: 0,
            delay: 700,
            duration: 600,
            onComplete: () => text.destroy()
        });
    }

        // Transformaciones: la carta se voltea y aparece con su nueva forma.
    async playTransformEvents(events, trigger, snapshot) {

        for (const event of events) {

            if (this.skipCombat) {
                break;
            }

            if (event.type !== "transform" || event.trigger !== trigger) {
                continue;
            }

            await this.playTransform(event, snapshot);

            // Cambios de aura que trae la nueva forma (+3 Ataque, +3 Salud...).
            for (const stats of events) {
                if (stats.type === "stats" && stats.trigger === "transform" && stats.cause === event.creature) {
                    this.showStatsEvent(stats, snapshot);
                } else if (stats.type === "counter" && stats.trigger === "transform" && stats.cause === event.creature) {
                    this.showCounterEvent(stats, snapshot);
                }
            }

            await this.wait(600);
        }
    }

    // Criaturas invocadas: aparecen en su espacio y se muestra lo que provoca su entrada.
    async playSummonEvents(events, trigger, snapshot) {

        for (const event of events) {

            if (!((event.type === "summon" || event.type === "succession") && event.trigger === trigger)) {
                continue;
            }

            const owner = this.gameState.players.find(p => p.id === event.playerId);
            const position = this.getSlotPosition(owner, event.zone, event.slot);

            // Se dibuja con las estadísticas con las que apareció, no con las finales.
            const card = this.drawCreatureCard({
                ...event.creature,
                statuses: null,
                attack: event.stats.attack,
                health: event.stats.health
            }, 0, 0);

            card.setScale(0).setPosition(position.x, position.y);

            if (owner === this.player2) {
                card.setRotation(Phaser.Math.DegToRad(180));
            }

            card.creatureRef = event.creature;
            (event.zone === "productionZone" ? owner.productionZoneVisual : owner.battlefieldVisual)?.add(card);

            // Las siguientes animaciones (ataques, golpes) la tratan como a cualquier carta.
            snapshot.cards.set(event.creature, card);
            snapshot.base.set(event.creature, { x: position.x, y: position.y, scale: 0.28 });

            this.spawnImpactSpark(position.x, position.y);

            await this.tweenAsync({
                targets: card,
                scale: 0.28,
                duration: this.skipCombat ? 0 : 350,
                ease: "Back.easeOut"
            });

            // Lo que provocó su entrada (recurso aleatorio, auras...).
            for (const entry of events) {

                if (entry === event || entry.cause !== event.creature) {
                    continue;
                }

                if (entry.type === "production") {
                    this.showAbilityGains(entry, snapshot);
                } else if (entry.type === "stats") {
                    this.showStatsEvent(entry, snapshot);
                } else if (entry.type === "status") {
                    this.showStatusEvent(entry, snapshot);
                } else if (entry.type === "counter") {
                    this.showCounterEvent(entry, snapshot);
                }
            }

            await this.wait(700);
        }
    }

    async playTransform(event, snapshot) {

        const old = snapshot.cards.get(event.creature);
        const base = snapshot.base.get(event.creature);

        if (!old || !base) {
            return;
        }

        const parent = old.parentContainer;

        // 1. Voltear la carta vieja.
        await this.tweenAsync({ targets: old, scaleX: 0, duration: 160 });

        // 2. La carta ya está en su estado final (después del combate), así que la nueva
        //    se dibuja con la forma nueva pero con los números que se veían hasta ahora.
        const next = this.drawCreatureCard({
            ...event.creature,
            ...event.form,
            attack: Number(old.attackText.text),
            health: Number(old.healthText.text)
        }, 0, 0);

        next.setScale(base.scale)
            .setPosition(old.x, old.y)
            .setRotation(old.rotation);

        next.creatureRef = event.creature;
        next.scaleX = 0;

        parent?.add(next);
        old.destroy();

        // Las siguientes animaciones usan la carta nueva.
        snapshot.cards.set(event.creature, next);

        this.spawnImpactSpark(base.x, base.y);

        // 3. Mostrar la forma nueva.
        await this.tweenAsync({ targets: next, scaleX: base.scale, duration: 160 });
    }

    // Habilidades con o sin costo: primero se ve el gasto (si lo hay) y después las mejoras.
    async playCostAbilities(events, trigger, snapshot) {

        const related = events.filter(event =>
            event.trigger === trigger &&
            (event.type === "spend" || event.type === "stats" || event.type === "counter") &&
            event.source
        );

        const sources = [...new Set(related.map(event => event.source))];

        for (const source of sources) {

            const group = related.filter(event => event.source === source);

            for (const spend of group.filter(event => event.type === "spend")) {
                this.showAbilitySpend(spend, snapshot);
                await this.wait(450);
            }

            for (const stats of group.filter(event => event.type === "stats")) {
                this.showStatsEvent(stats, snapshot);
            }

            for (const counter of group.filter(event => event.type === "counter")) {
                this.showCounterEvent(counter, snapshot);
            }

            await this.wait(800);
        }
    }

    // Habilidades "al terminar el turno" (ID 22): se muestran antes de la producción y el combate.
    async playTurnEndEvents(events, snapshot) {

        for (const event of events) {

            if (event.type === "counter") {
                this.showCounterEvent(event, snapshot);
            } else if (event.type === "stats") {
                this.showStatsEvent(event, snapshot);
            }
        }

        await this.wait(900);
    }
    
    // --------------------------------------------------
    // FIN DE LA PARTIDA
    // --------------------------------------------------

        // --------------------------------------------------
    // HABILIDAD ACTIVA: ENVIAR UN ALIADO AL CEMENTERIO (ID 12)
    // --------------------------------------------------

    // Marco verde pulsante en las criaturas que pueden usar su habilidad ahora.
    drawActiveAbilityMarkers() {

        if (this.activeMarkers?.active) {
            this.activeMarkers.destroy();
        }

        const markers = this.add.container(0, 0).setDepth(20);
        this.activeMarkers = markers;

        if (this.combatAnimating) {
            return;
        }

        for (const key of ["battlefieldVisual", "productionZoneVisual"]) {
            for (const card of this.player1[key]?.list ?? []) {

                if (
                    !card.creatureRef ||
                    (
                        checkSacrificeAlly(this.gameState, card.creatureRef) !== null &&
                        checkActiveAbility(this.gameState, card.creatureRef) !== null
                    )
                ) {
                    continue;
                }

                const frame = this.add.rectangle(card.x, card.y, 66, 90)
                    .setStrokeStyle(2, 0x7CFC90);

                markers.add(frame);

                this.tweens.add({
                    targets: frame,
                    alpha: { from: 1, to: 0.3 },
                    duration: 800,
                    yoyo: true,
                    repeat: -1
                });
            }
        }
    }

    // Clic izquierdo en una criatura del tablero.
    handleBoardCreatureClick(creature) {

        if (this.combatAnimating || this.gameState.gameOver || !this.isMyTurn()) {
            return;
        }

        const player = this.player1;

        const isOwn =
            player.battlefield.includes(creature) ||
            player.productionZone.includes(creature);

        if (this.sacrificeMode?.kind === "grinder") {

            if (!isOwn) {
                this.showFloatingMessage("Elige una criatura tuya.", "#ff7777");
                return;
            }

            this.confirmGrinderSacrifice(creature);
            return;
        }

        if (this.sacrificeMode?.kind === "utility") {
            this.confirmUtilityTarget(this.sacrificeMode.handIndex, creature);
            return;
        }

        if (this.sacrificeMode?.kind === "transform") {

            const { carrier } = this.sacrificeMode;

            if (creature === carrier) {
                this.cancelSacrificeMode();
                return;
            }

            if (!transformTargets(this.gameState, carrier).includes(creature)) {
                this.showFloatingMessage("Solo criaturas de Rareza igual o menor y con otro nombre.", "#ff7777");
                return;
            }

            this.confirmTransform(carrier, creature);
            return;
        }

        // Ya se está eligiendo a quién enviar.
        if (this.sacrificeMode) {

            if (creature === this.sacrificeMode.carrier) {
                this.cancelSacrificeMode();
                return;
            }

            if (!isOwn) {
                this.showFloatingMessage("Elige a un aliado tuyo.", "#ff7777");
                return;
            }

            this.confirmSacrifice(this.sacrificeMode.carrier, creature);
            return;
        }

        // Habilidades activas sin objetivo (ID 4 y 68).
        if (isOwn && activeTemplateOf(creature)) {

            const blocked = checkActiveAbility(this.gameState, creature);

            if (blocked) {
                this.showFloatingMessage(blocked, "#ff7777");
                return;
            }

            const template = activeTemplateOf(creature);

            if (template === "transformIntoBoard") {
                this.startTransformMode(creature);
            } else if (template === "redrawHand") {
                this.confirmActiveAbility(creature);
            } else {
                this.performActiveAbility(creature);
            }

            return;
        }

        if (!isOwn || !hasAbilityTemplate(creature, "sacrificeAlly")) {
            return;
        }

        const blocked = checkSacrificeAlly(this.gameState, creature);

        if (blocked) {
            this.showFloatingMessage(blocked, "#ff7777");
            return;
        }

        this.startSacrificeMode(creature);
    }

    startSacrificeMode(carrier) {

        this.clearHandSelection();
        this.cancelSacrificeMode();

        const marks = [];

        for (const key of ["battlefieldVisual", "productionZoneVisual"]) {
            for (const card of this.player1[key]?.list ?? []) {

                if (!card.creatureRef) {
                    continue;
                }

                const isCarrier = card.creatureRef === carrier;
                const color = isCarrier ? 0x7CFC90 : 0xff5555;

                marks.push(
                    this.add.rectangle(card.x, card.y, 66, 90, color, 0.15)
                        .setStrokeStyle(2, color)
                        .setDepth(20)
                );
            }
        }

        const hint = this.add.text(
            800, 450,
            "Elige un aliado para enviarlo al Cementerio · clic en el vacío para cancelar",
            {
                fontSize: "13px",
                color: "#facc15",
                backgroundColor: "#171923",
                padding: { x: 10, y: 5 }
            }
        ).setOrigin(0.5).setDepth(200);

        this.sacrificeMode = { carrier, marks, hint };
    }

    // Consumible con objetivo: marca las criaturas de ambos tableros y espera un clic.
    startUtilityTargetMode(handIndex) {

        this.clearHandSelection();
        this.cancelSacrificeMode();

        const marks = [];

        for (const player of [this.player1, this.player2]) {
            for (const key of ["battlefieldVisual", "productionZoneVisual"]) {
                for (const card of player[key]?.list ?? []) {

                    if (!card.creatureRef) {
                        continue;
                    }

                    const color = player === this.player1 ? 0x7CFC90 : 0xff5555;

                    marks.push(
                        this.add.rectangle(card.x, card.y, 66, 90, color, 0.15)
                            .setStrokeStyle(2, color)
                            .setDepth(20)
                    );
                }
            }
        }

        if (marks.length === 0) {
            this.showFloatingMessage("No hay criaturas en el tablero.", "#ff7777");
            return;
        }

        const hint = this.add.text(
            800, 450,
            "Elige una criatura (tuya o del rival) · clic en el vacío para cancelar",
            {
                fontSize: "13px",
                color: "#facc15",
                backgroundColor: "#171923",
                padding: { x: 10, y: 5 }
            }
        ).setOrigin(0.5).setDepth(200);

        this.sacrificeMode = { kind: "utility", handIndex, marks, hint };
    }

    // ID 115: marca las criaturas a las que puede transformarse y espera un clic.
    startTransformMode(carrier) {

        this.clearHandSelection();
        this.cancelSacrificeMode();

        const valid = new Set([carrier, ...transformTargets(this.gameState, carrier)]);
        const marks = [];

        for (const player of [this.player1, this.player2]) {
            for (const key of ["battlefieldVisual", "productionZoneVisual"]) {
                for (const card of player[key]?.list ?? []) {

                    if (!card.creatureRef || !valid.has(card.creatureRef)) {
                        continue;
                    }

                    const color = card.creatureRef === carrier ? 0xfacc15 : (player === this.player1 ? 0x7CFC90 : 0xff5555);

                    marks.push(
                        this.add.rectangle(card.x, card.y, 66, 90, color, 0.15)
                            .setStrokeStyle(2, color)
                            .setDepth(20)
                    );
                }
            }
        }

        const hint = this.add.text(
            800, 450,
            "Elige la criatura en la que te transformarás · clic en el vacío para cancelar",
            { fontSize: "13px", color: "#facc15", backgroundColor: "#171923", padding: { x: 10, y: 5 } }
        ).setOrigin(0.5).setDepth(200);

        this.sacrificeMode = { kind: "transform", carrier, marks, hint };
    }

    confirmTransform(carrier, target) {

        const popup = this.add.container(800, 450).setDepth(1200);

        const overlay = this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive();
        const box = this.add.rectangle(0, 0, 440, 150, 0x171923, 0.98)
            .setStrokeStyle(2, 0x78839c)
            .setInteractive();

        const text = this.add.text(
            0, -30,
            `¿Transformar a ${carrier.name} en ${target.name}?\nPerderá su habilidad actual.`,
            { fontSize: "15px", color: "#ffffff", align: "center", wordWrap: { width: 400 } }
        ).setOrigin(0.5);

        popup.add([overlay, box, text]);

        const addButton = (x, label, color, action) => {

            const background = this.add.rectangle(x, 45, 150, 40, 0x343b4c)
                .setStrokeStyle(2, color)
                .setInteractive({ useHandCursor: true });

            const caption = this.add.text(x, 45, label, {
                fontSize: "15px", color: "#ffffff", fontStyle: "bold"
            }).setOrigin(0.5);

            background.on("pointerdown", action);
            popup.add([background, caption]);
        };

        addButton(-85, "CONFIRMAR", 0x7CFC90, () => {

            popup.destroy();

            const own = locateCreature(this.player1, target);
            const place = own ?? locateCreature(this.player2, target);

            this.cancelSacrificeMode();

            this.runActiveAbility({
                type: "activate",
                carrier: locateCreature(this.player1, carrier),
                target: { side: own ? "own" : "enemy", ...place }
            });
        });

        addButton(85, "CANCELAR", 0xff7777, () => popup.destroy());
    }

    confirmUtilityTarget(handIndex, creature) {

        const own = locateCreature(this.player1, creature);
        const place = own ?? locateCreature(this.player2, creature);

        if (!place) {
            return;
        }

        this.cancelSacrificeMode();

        this.activateUtility({
            type: "activateUtility",
            handIndex,
            target: { side: own ? "own" : "enemy", ...place }
        });
    }

    cancelSacrificeMode() {

        if (!this.sacrificeMode) {
            return;
        }

        this.sacrificeMode.marks.forEach(mark => mark.destroy());
        this.sacrificeMode.hint.destroy();
        this.sacrificeMode = null;
    }

    // Confirmación: enviar una carta al Cementerio no se puede deshacer.
    confirmSacrifice(carrier, target) {

        const popup = this.add.container(800, 450).setDepth(1200);

        const overlay = this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive();

        const box = this.add.rectangle(0, 0, 440, 170, 0x171923, 0.98)
            .setStrokeStyle(2, 0x78839c)
            .setInteractive();

        const text = this.add.text(
            0, -35,
            `¿Enviar a ${target.name} al Cementerio?\nSe activará la habilidad de ${carrier.name}.\nNo se puede deshacer.`,
            {
                fontSize: "15px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: 400 }
            }
        ).setOrigin(0.5);

        popup.add([overlay, box, text]);

        const addButton = (x, label, color, action) => {

            const background = this.add.rectangle(x, 50, 150, 40, 0x343b4c)
                .setStrokeStyle(2, color)
                .setInteractive({ useHandCursor: true });

            const caption = this.add.text(x, 50, label, {
                fontSize: "15px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5);

            background.on("pointerdown", action);
            popup.add([background, caption]);
        };

        addButton(-85, "CONFIRMAR", 0x7CFC90, () => {
            popup.destroy();
            this.performSacrifice(carrier, target);
        });

        addButton(85, "CANCELAR", 0xff7777, () => popup.destroy());
    }

    performSacrifice(carrier, target) {

        this.runSacrifice({
            type: "sacrifice",
            carrier: locateCreature(this.player1, carrier),
            target: locateCreature(this.player1, target)
        });
    }

    async runSacrifice(action, remote = null) {

        // Quien juega ahora (yo o el rival).
        const owner = this.gameState.currentPlayer;

        const carrier = owner[action.carrier.zone][action.carrier.slot];
        const target = owner[action.target.zone][action.target.slot];

        // Estado visual ANTES de cambiar la lógica (mismo patrón que el combate).
        const snapshot = this.captureCombatSnapshot();
        const result = this.act(action, remote ? { remote: true, message: remote } : {});

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return;
        }

        this.cancelSacrificeMode();

        if (this.activeMarkers?.active) {
            this.activeMarkers.destroy();
        }

        this.beginAnimationLayer();

        try {

            const events = result.abilityEvents;

            // Lo que produce al caer ("al retirarse").
            for (const event of events) {
                if (event.trigger === "onDeath" && event.creature === target) {
                    this.showAbilityGains(event, snapshot);
                }
            }

            const graveyardCount = new Map([[owner, owner.graveyard.length - 1]]);

            await this.playDefeat(
                { playerId: owner.id, creature: target, zone: result.zone },
                snapshot,
                graveyardCount
            );

            snapshot.events = events;

            this.showDeathBoosts(events, [target], snapshot);

            // Auras que cambian al caer, y después la mejora de la portadora.
            for (const event of events) {
                if (event.type === "stats" && event.trigger === "aura") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            for (const event of events) {
                if (event.type === "stats" && event.trigger === "onActivate") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(900);

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();
            this.processRemoteQueue();
        }
    }

    // Picadora: marca tus criaturas y espera un clic.
    startGrinderSacrificeMode() {

        this.clearHandSelection();
        this.cancelSacrificeMode();

        const marks = [];

        for (const key of ["battlefieldVisual", "productionZoneVisual"]) {
            for (const card of this.player1[key]?.list ?? []) {

                if (!card.creatureRef) {
                    continue;
                }

                marks.push(
                    this.add.rectangle(card.x, card.y, 66, 90, 0xff5555, 0.15)
                        .setStrokeStyle(2, 0xff5555)
                        .setDepth(20)
                );
            }
        }

        if (marks.length === 0) {
            this.showFloatingMessage("No tienes criaturas en el tablero.", "#ff7777");
            return;
        }

        const hint = this.add.text(
            800, 450,
            "Elige una criatura para sacrificarla en la Picadora · clic en el vacío para cancelar",
            { fontSize: "13px", color: "#facc15", backgroundColor: "#171923", padding: { x: 10, y: 5 } }
        ).setOrigin(0.5).setDepth(200);

        this.sacrificeMode = { kind: "grinder", marks, hint };
    }

    confirmGrinderSacrifice(target) {

        const popup = this.add.container(800, 450).setDepth(1200);

        const overlay = this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive();
        const box = this.add.rectangle(0, 0, 440, 150, 0x171923, 0.98)
            .setStrokeStyle(2, 0x78839c)
            .setInteractive();

        const text = this.add.text(
            0, -30,
            `¿Sacrificar a ${target.name} en la Picadora?\nSe enviará al Cementerio.\nNo se puede deshacer.`,
            { fontSize: "15px", color: "#ffffff", align: "center", wordWrap: { width: 400 } }
        ).setOrigin(0.5);

        popup.add([overlay, box, text]);

        const addButton = (x, label, color, action) => {

            const background = this.add.rectangle(x, 45, 150, 40, 0x343b4c)
                .setStrokeStyle(2, color)
                .setInteractive({ useHandCursor: true });

            const caption = this.add.text(x, 45, label, {
                fontSize: "15px", color: "#ffffff", fontStyle: "bold"
            }).setOrigin(0.5);

            background.on("pointerdown", action);
            popup.add([background, caption]);
        };

        addButton(-85, "CONFIRMAR", 0x7CFC90, () => {
            popup.destroy();
            this.runGrinderSacrifice({
                type: "grindSacrifice",
                target: locateCreature(this.player1, target)
            });
        });

        addButton(85, "CANCELAR", 0xff7777, () => popup.destroy());
    }

    // Igual que runSacrifice, pero sin portadora ni habilidad que se active.
    async runGrinderSacrifice(action, remote = null) {

        const owner = this.gameState.currentPlayer;
        const target = owner[action.target.zone][action.target.slot];

        const snapshot = this.captureCombatSnapshot();
        const result = this.act(action, remote ? { remote: true, message: remote } : {});

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return;
        }

        this.cancelSacrificeMode();

        this.beginAnimationLayer();

        try {

            const events = result.abilityEvents;

            for (const event of events) {
                if (event.trigger === "onDeath" && event.creature === target) {
                    this.showAbilityGains(event, snapshot);
                }
            }

            const graveyardCount = new Map([[owner, owner.graveyard.length - 1]]);

            await this.playDefeat(
                { playerId: owner.id, creature: target, zone: result.zone },
                snapshot,
                graveyardCount
            );

            snapshot.events = events;

            this.showDeathBoosts(events, [target], snapshot);

            for (const event of events) {
                if (event.type === "stats" && event.trigger === "aura") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(900);

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();
            this.processRemoteQueue();
        }
    }

    // Confirmación de la 68: cambia toda tu mano.
    confirmActiveAbility(carrier) {

        const popup = this.add.container(800, 450).setDepth(1200);

        const overlay = this.add.rectangle(0, 0, 1600, 900, 0x000000, 0.55).setInteractive();

        const box = this.add.rectangle(0, 0, 440, 170, 0x171923, 0.98)
            .setStrokeStyle(2, 0x78839c)
            .setInteractive();

        const text = this.add.text(
            0, -35,
            `¿Regresar tu mano al Mazo, barajar y robar cartas nuevas?\nSe activará la habilidad de ${carrier.name}.\nSolo una vez por turno.`,
            {
                fontSize: "15px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: 400 }
            }
        ).setOrigin(0.5);

        popup.add([overlay, box, text]);

        const addButton = (x, label, color, action) => {

            const background = this.add.rectangle(x, 50, 150, 40, 0x343b4c)
                .setStrokeStyle(2, color)
                .setInteractive({ useHandCursor: true });

            const caption = this.add.text(x, 50, label, {
                fontSize: "15px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5);

            background.on("pointerdown", action);
            popup.add([background, caption]);
        };

        addButton(-85, "CONFIRMAR", 0x7CFC90, () => {
            popup.destroy();
            this.performActiveAbility(carrier);
        });

        addButton(85, "CANCELAR", 0xff7777, () => popup.destroy());
    }

    performActiveAbility(carrier) {

        this.runActiveAbility({
            type: "activate",
            carrier: locateCreature(this.player1, carrier)
        });
    }

    // ID 4 y 68. remote = null: la uso yo. remote = mensaje: la usó el rival.
    async runActiveAbility(action, remote = null) {

        // Quien juega ahora (yo o el rival).
        const owner = this.gameState.currentPlayer;

        // Estado visual ANTES de cambiar la lógica (mismo patrón que el combate).
        const snapshot = this.captureCombatSnapshot();
        const result = this.act(action, remote ? { remote: true, message: remote } : {});

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return;
        }

        if (this.activeMarkers?.active) {
            this.activeMarkers.destroy();
        }

        this.beginAnimationLayer();

        try {

            await this.playTransformEvents(result.abilityEvents ?? [], "onActivate", snapshot);

            for (const event of (result.abilityEvents ?? [])) {
                if (event.type === "stats" && event.trigger === "onActivate") {
                    this.showStatsEvent(event, snapshot);
                }
            }

            await this.wait(900);

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();
            this.processRemoteQueue();
        }

        // Lo que solo ve quien usó la habilidad (en online, el rival no ve nada).
        if (owner !== this.player1) {
            return;
        }

        if (result.template === "redrawHand") {
            await this.playDrawAnimation();
        } else if (result.template === "peekDeck") {
            this.showDeckPeek(result);
        }
    }

    // ID 4: la siguiente carta del Mazo, en grande (se cierra con un clic).
    showDeckPeek(result) {

        if (!result.peeked) {
            return;
        }

        this.showCardPreview(result.peeked, "creature");

        this.cardPreview?.add(
            this.add.text(
                800, 36,
                "Siguiente carta de tu Mazo",
                {
                    fontSize: "20px",
                    color: "#facc15",
                    fontStyle: "bold",
                    stroke: "#000000",
                    strokeThickness: 3
                }
            ).setOrigin(0.5)
        );
    }

    // Consumible / Evento. remote = null: lo activo yo. remote = mensaje: lo activó el rival.
    activateUtility(action, remote = null) {

        // Quien juega ahora (yo o el rival).
        const owner = this.gameState.currentPlayer;

        // Estado visual ANTES de aplicar la acción, para animar los efectos.
        const snapshot = this.captureCombatSnapshot();

        const result = this.act(action, remote ? { remote: true, message: remote } : {});

        if (!result.success) {
            this.showFloatingMessage(result.message, "#ff7777");
            return false;
        }

        this.playUtilityActivation(result, owner, snapshot)
            .catch(error => console.error("Error en la animación:", error));

        return true;
    }

    // Vista ampliada 3 s -> la carta viaja al Cementerio -> se muestran los efectos.
    async playUtilityActivation(result, owner, snapshot) {

        this.closeAllPopups();
        this.clearHandSelection();
        this.waitingTurnText?.setVisible(false);
        this.handContainer?.setVisible(false);
        this.combatAnimating = true;
        this.skipCombat = false;

        try {

            const reveal = this.add.container(0, 0).setDepth(3500);

            const overlay = this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.75)
                .setInteractive();

            const card = this.drawUtilityCard(result.utility, 0, 0)
                .setPosition(800, 440)
                .setScale(2.5);

            card.each(child => {
                if (child instanceof Phaser.GameObjects.Text) {
                    child.setResolution(3);
                }
            });

            const title = this.add.text(
                800, 36,
                `${this.getPlayerName(owner)} activó ${result.utility.name}`,
                {
                    fontSize: "20px",
                    color: "#facc15",
                    fontStyle: "bold",
                    stroke: "#000000",
                    strokeThickness: 3
                }
            ).setOrigin(0.5);

            reveal.add([overlay, card, title]);

            // 1. Vista ampliada durante 3 segundos.
            await this.wait(3000);

            // 2. Viaja al Cementerio de su dueño.
            const graveyard = owner === this.player1
                ? { x: 1520, y: 570 }
                : { x: 80, y: 330 };

            title.destroy();

            await Promise.all([
                this.tweenAsync({ targets: overlay, alpha: 0, duration: 450 }),
                this.tweenAsync({
                    targets: card,
                    x: graveyard.x,
                    y: graveyard.y,
                    scale: 0.28,
                    duration: 450,
                    ease: "Cubic.easeIn"
                })
            ]);

            // 3. La carta ya está en el Cementerio: se actualiza su contador.
            const graveyardCount = new Map(snapshot.graveyard);
            graveyardCount.set(owner, (graveyardCount.get(owner) ?? 0) + 1);
            owner.graveyardLabel?.setText(`CEMENTERIO\n${graveyardCount.get(owner)}`);
            this.refreshLossCounter(owner, graveyardCount.get(owner));

            // 4. Efectos sobre el tablero.
            await this.playUtilityEffects(result, snapshot, graveyardCount);

        } catch (error) {
            console.error("Error en la animación:", error);
        } finally {
            this.combatAnimating = false;
            this.buildBoard();
            this.processRemoteQueue();
        }

        // Cartas nuevas del evento "Rebaraja y roba" (solo las ve quien lo activó).
        if (owner === this.player1) {

            // Cartas nuevas del evento "Rebaraja y roba" (ID 18).
            if (result.drawn?.length) {
                await this.playDrawAnimation();
            }

            // Evento "Busca" (ID 21): abre la selección del Mazo.
            this.checkPendingSearch();
        }
    }

    // Efectos de la utilidad: cambios de Salud, estados curados, recursos y criaturas caídas.
    async playUtilityEffects(result, snapshot, graveyardCount) {

        const events = result.abilityEvents ?? [];
        let shown = false;

        // ID 26: las copias aparecen en el Campo de Batalla.
        await this.playSummonEvents(events, "utility", snapshot);

        for (const event of events) {

            if (event.trigger !== "utility") {
                continue;
            }

            if (event.type === "terrain") {
                this.drawTerrainSlot();
                this.pulseTerrain();
                this.showFloatingMessage(`${event.card.name} entró al espacio de Terreno.`, "#facc15");
                shown = true;
                continue;
            }

            if (event.type === "stats") {
                this.showStatsEvent(event, snapshot);
            } else if (event.type === "status") {
                this.showStatusEvent(event, snapshot);
            } else if (event.type === "counter") {
                this.showCounterEvent(event, snapshot);
            } else if (event.type === "resources") {
                this.showResourceGains(event);
            }

            shown = true;
        }

        if (shown) {
            await this.wait(1000);
        }

        // Criaturas que evitaron caer.
        for (const event of events) {

            if (event.type === "saved") {
                this.showSavedEvent(event, snapshot);
                await this.wait(700);
            }
        }

        // Criaturas que cayeron.
        snapshot.events = events;
        
        for (const defeat of (result.defeatedCreatures ?? [])) {

            for (const ability of events) {
                if (ability.trigger === "onDeath" && ability.creature === defeat.creature) {
                    this.showAbilityGains(ability, snapshot);
                }
            }

            await this.playDefeat(defeat, snapshot, graveyardCount);

            this.showDeathBoosts(events, [defeat.creature], snapshot);

            for (const event of events) {
                if (event.type === "stats" && event.trigger === "aura" && event.cause === defeat.creature) {
                    this.showStatsEvent(event, snapshot);
                }
            }
        }

        await this.wait(300);
    }

    // Recursos otorgados por una utilidad: aviso junto al panel de recursos del jugador.
    showResourceGains(event) {

        const player = this.gameState.players.find(p => p.id === event.playerId);

        const resources = (event.gains ?? [])
            .map(gain => ({
                image: PRODUCTION_RESOURCES.find(([key]) => key === gain.resource)?.[1],
                amount: gain.amount
            }))
            .filter(resource => resource.image);

        if (resources.length === 0) {
            return;
        }

        const isMine = player === this.player1;

        this.refreshResourcesPanels();
        this.showProductionPopup({
            x: isMine ? 145 : 1455,
            y: isMine ? 830 : 250,
            resources,
            noGlow: true
        });
    }

    showVictoryScreen(winner) {
        this.handContainer?.setVisible(false);

        const screen = this.add.container(0, 0).setDepth(5000);

        // Capa que cubre todo el tablero y bloquea sus clics.
        const overlay = this.add.rectangle(
            800, 450,
            1600, 900,
            0x000000,
            0.85
        ).setInteractive();

        const isDraw = winner === null;

        const title = this.add.text(
            800, 360,
            isDraw
                ? "EMPATE"
                : `¡${this.getPlayerName(winner).toUpperCase()} GANA!`,
            {
                fontSize: "56px",
                color: isDraw ? "#facc15" : "#7CFC90",
                fontStyle: "bold"
            }
        ).setOrigin(0.5);

        const reason = this.gameState.gameOverReason;
        const loser = winner
            ? this.getPlayerName(winner === this.player1 ? this.player2 : this.player1)
            : null;

        let subtitleText;

        if (reason === "tiebreak") {
            subtitleText = isDraw
                ? "Ambos se quedaron sin cartas y empatan en salud."
                : "Ambos se quedaron sin cartas: gana quien tiene más salud.";
        } else if (reason === "noCards") {
            subtitleText = `${loser} se quedó sin cartas.`;
        } else if (reason === "surrender") {
            subtitleText = `${loser} se rindió.`;
        } else {
            subtitleText = isDraw
                ? "Ambos jugadores se quedaron sin salud."
                : `${loser} se quedó sin salud.`;
        }

        const subtitle = this.add.text(800, 430, subtitleText, {
            fontSize: "18px",
            color: "#cbd5e1"
        }).setOrigin(0.5);

        screen.add([overlay, title, subtitle]);

        // Botones.
        const buttons = this.online
            ? [
                {
                    label: "MENÚ PRINCIPAL",
                    y: 520,
                    action: () => this.leaveOnline()
                }
            ]
            : [
                {
                    label: "JUGAR DE NUEVO",
                    y: 520,
                    action: () => this.scene.restart({ playerNames: this.playerNames, decks: this.localDecks })
                },
                {
                    label: "MENÚ PRINCIPAL",
                    y: 590,
                    action: () => this.scene.start("MenuScene")
                }
            ];

        for (const { label, y, action } of buttons) {

            const button = this.add.rectangle(
                800, y,
                280, 50,
                0x343b4c
            ).setStrokeStyle(2, 0x78839c)
            .setInteractive({ useHandCursor: true });

            const text = this.add.text(
                800, y,
                label,
                {
                    fontSize: "18px",
                    color: "#ffffff",
                    fontStyle: "bold"
                }
            ).setOrigin(0.5);

            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));
            button.on("pointerdown", action);

            screen.add([button, text]);
        }
    }

    // --------------------------------------------------
    // VISTA AMPLIADA DE CARTAS
    // --------------------------------------------------

    // Permite ampliar una carta del tablero con clic derecho.
    enableCardPreview(cardContainer, cardData, cardType) {

        cardContainer.setSize(215, 300);
        cardContainer.setInteractive();

        cardContainer.on("pointerdown", (pointer) => {

            cardContainer.wasDragged = false;

            if (pointer.rightButtonDown()) {
                this.showCardPreview(cardData, cardType);
            }
        });

        if (cardType !== "creature") {
            return;
        }

        // Clic izquierdo en una criatura: habilidades activas.
        // Si fue un arrastre, no cuenta como clic.
        cardContainer.on("pointerup", (pointer) => {

            if (pointer.rightButtonReleased() || cardContainer.wasDragged) {
                return;
            }

            this.handleBoardCreatureClick(cardData);
        });

        // Las criaturas propias del tablero se pueden mover arrastrándolas.
        const isOwn =
            this.player1.battlefield.includes(cardData) ||
            this.player1.productionZone.includes(cardData);

        if (isOwn) {
            this.enableBoardDrag(cardContainer, cardData);
        }
    }

    // Arrastrar una criatura propia a otro espacio del tablero (una vez por turno).
    enableBoardDrag(card, creature) {

        this.input.setDraggable(card);

        card.on("dragstart", (pointer) => {

            // Se marca siempre para que el arrastre no cuente como clic.
            card.wasDragged = true;
            card.ignoreDrag = true;

            if (!pointer.leftButtonDown()) {
                return;
            }

            let blocked = null;

            if (this.sacrificeMode || this.combatAnimating || !this.canActNow()) {
                blocked = this.online && !this.isMyTurn() ? "No es tu turno." : "No puedes mover cartas ahora.";
            }

            if (blocked) {
                this.showFloatingMessage(blocked, "#ff7777");
                return;
            }

            card.ignoreDrag = false;

            this.clearHandSelection();
            this.hideCardPreview();
            this.setGrinderDropHighlight(true);

            // Por encima del resto del tablero mientras se arrastra.
            this.liftCard(card);
            card.setScale(0.35);
        });

        card.on("drag", (pointer, dragX, dragY) => {

            if (!card.ignoreDrag) {
                card.setPosition(dragX, dragY);
            }
        });

        card.on("dragend", (pointer) => {

            if (card.ignoreDrag) {
                card.ignoreDrag = false;
                return;
            }

            this.setGrinderDropHighlight(false);

            // Soltada sobre la Picadora: sacrificio directo (solo pide confirmación).
            const grinder = this.player1.grinderVisual;

            if (grinder?.active && grinder.getBounds().contains(pointer.x, pointer.y)) {

                if (this.player1.grinderSacrificeUsed) {
                    this.showFloatingMessage("Ya sacrificaste una criatura en la Picadora este turno.", "#ff7777");
                } else {
                    this.confirmGrinderSacrifice(creature);
                }

                this.time.delayedCall(0, () => {
                    card.destroy();
                    this.refreshBoardZones();
                    this.refreshResourcesPanels();
                });

                return;
            }

            const dropZone = this.getDropZoneAt(pointer.x, pointer.y);
            let result = null;

            if (dropZone && !["tamingSlot", "terrain", "activate"].includes(dropZone.zone)) {

                const from = locateCreature(this.player1, creature);

                const sameSpot = from &&
                    from.zone === dropZone.zone &&
                    from.slot === dropZone.slotIndex;

                if (from && !sameSpot) {
                    result = this.act({
                        type: "move",
                        from,
                        to: { zone: dropZone.zone, slot: dropZone.slotIndex }
                    });

                    this.showFloatingMessage(
                        result.message,
                        result.success ? "#7CFC90" : "#ff7777"
                    );
                }
            }

            // Se redibuja en el siguiente fotograma: la carta arrastrada se
            // destruye y el tablero vuelve a dibujarse (si no se movió, regresa sola).
            this.time.delayedCall(0, () => {
                card.destroy();
                this.refreshBoardZones();
                this.refreshResourcesPanels();
                this.showStatEvents(result?.success ? result.abilityEvents : []);
            });
        });
    }

    // Resalta la Picadora mientras se arrastra una criatura propia.
    setGrinderDropHighlight(on) {

        const image = this.player1.grinderVisual;

        if (!image?.active) {
            return;
        }

        if (on) {
            image.setTint(0xff9999);
        } else {
            image.clearTint();
        }
    }

    showCardPreview(cardData, cardType, stack = null) {

        this.hideCardPreview();

        // Por encima de todo, incluidos los menús.
        const preview = this.add.container(0, 0).setDepth(3000);
        this.cardPreview = preview;

        // Capa que cubre toda la pantalla y recibe el clic para cerrar.
        const overlay = this.add.rectangle(
            800, 450,
            1600, 900,
            0x000000,
            0.7
        ).setInteractive();

        preview.add(overlay);

        const card = cardType === "creature"
            ? this.drawAnyCard(cardData, 0, 0)
            : this.drawItemCard(cardData, 0, 0);

        card.setPosition(800, 440).setScale(2.5);

        // Aumentar la resolución de los textos para que no se vean borrosos.
        card.each(child => {
            if (child instanceof Phaser.GameObjects.Text) {
                child.setResolution(3);
            }
        });

        preview.add(card);

        const hint = this.add.text(
            800, 880,
            "Haz clic en cualquier parte para cerrar",
            {
                fontSize: "14px",
                color: "#cbd5e1"
            }
        ).setOrigin(0.5);

        preview.add(hint);

        // Carta con una devorada debajo: flechas para alternar entre ambas.
        const pair = stack ?? (cardData?.devoured ? { main: cardData, index: 0 } : null);

        if (pair && cardType === "creature") {

            const other = pair.index === 0 ? pair.main.devoured : pair.main;
            const nextIndex = pair.index === 0 ? 1 : 0;

            preview.add(this.add.text(800, 60, pair.index === 0 ? "Carta principal" : "Carta devorada", {
                fontSize: "22px", color: "#facc15", fontStyle: "bold"
            }).setOrigin(0.5));

            for (const [x, symbol] of [[250, "◀"], [1350, "▶"]]) {

                const arrow = this.add.text(x, 440, symbol, { fontSize: "80px", color: "#facc15" })
                    .setOrigin(0.5).setInteractive({ useHandCursor: true });

                arrow.on("pointerup", () => {
                    this.showCardPreview(other, "creature", { main: pair.main, index: nextIndex });
                });

                preview.add(arrow);
            }
        }

        // Cerrar al soltar el clic. Así el clic que cierra la vista
        // no llega a las cartas que están debajo.
        let armed = false;

        overlay.on("pointerdown", () => {
            armed = true;
        });

        overlay.on("pointerup", () => {
            if (armed) {
                this.hideCardPreview();
            }
        });
    }

    hideCardPreview() {

        if (this.cardPreview) {
            this.cardPreview.destroy();
            this.cardPreview = null;
        }
    }

    // ID 75: carta del rival revelada al empezar mi turno (se cierra con un clic).
    showTurnReveal() {

        const reveal = this.gameState.reveal;

        // Solo la ve quien tiene la habilidad (en online, el rival no ve nada).
        if (!reveal || reveal.playerId !== this.player1.id || this.gameState.gameOver) {
            return;
        }

        this.gameState.reveal = null;   // se muestra una sola vez

        this.showCardPreview(reveal.card, "creature");

        this.cardPreview?.add(
            this.add.text(
                800, 36,
                `${reveal.source.name} reveló una carta de la mano de ${this.getPlayerName(this.player2)}`,
                {
                    fontSize: "20px",
                    color: "#facc15",
                    fontStyle: "bold",
                    stroke: "#000000",
                    strokeThickness: 3
                }
            ).setOrigin(0.5)
        );
    }

    // Redibujar todo lo que puede cambiar al pasar de turno.
    refreshAfterTurn() {

        // Recursos, cinturón, domesticación, producción y campo de batalla.
        this.updateResourceDisplay();

        // Manos (el nuevo jugador activo robó carta).
        this.drawHand();
        this.drawPlayer2Hand();

        // Pilas de mazo y cementerio.
        this.updateCardContainers();

        for (const player of [this.player1, this.player2]) {
            player.deckLabel?.setText(`MAZO\n${player.deck.length}`);
            player.graveyardLabel?.setText(`CEMENTERIO\n${player.graveyard.length}`);
            this.refreshLossCounter(player);
        }

        // Vida de los jugadores.
        this.player1HealthText.setText(this.player1.health);
        this.player2HealthText.setText(this.player2.health);

        this.updateTurnIndicator();
    }

    drawDeckPanel(player, x, y, playerName) {

        const panel = this.add.rectangle(
            x, y,
            86, 120,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        panel.setDepth(0);

        // Mostrar el reverso si el mazo contiene cartas.
        this.drawCardStack(
            player,
            x,
            y,
            86,
            120,
            "deckVisual"
        );

        // Texto de cantidad, siempre por encima de las cartas.
        const label = this.add.text(
            x, y + 48,
            `MAZO\n${player.deck.length}`,
            {
                fontSize: "12px",
                color: "#ffffff",
                align: "center",
                backgroundColor: "#171923"
            }
        ).setOrigin(0.5);

        label.setDepth(2);
        player.deckLabel = label;

        // Solo el jugador activo puede consultar su propio mazo.
        if (player === this.player1) {
            panel.setInteractive({ useHandCursor: true });
            label.setInteractive({ useHandCursor: true });

            panel.on("pointerdown", () => {
                this.showDeckPopup(player, playerName);
            });

            label.on("pointerdown", () => {
                this.showDeckPopup(player, playerName);
            });
        }
    }

    drawGraveyardPanel(player, x, y) {

        const panel = this.add.rectangle(
            x, y,
            86, 120,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        panel.setDepth(0);

        // Mostrar el reverso si hay cartas en el cementerio.
        this.drawCardStack(
            player,
            x,
            y,
            86,
            120,
            "graveyardVisual"
        );

        const label = this.add.text(
            x, y + 48,
            `CEMENTERIO\n${player.graveyard.length}`,
            {
                fontSize: "11px",
                color: "#ffffff",
                align: "center",
                backgroundColor: "#171923"
            }
        ).setOrigin(0.5);

        label.setDepth(2);
        player.graveyardLabel = label;

        // Permitir abrir el Cementerio.
        panel.setInteractive({ useHandCursor: true });
        label.setInteractive({ useHandCursor: true });

        panel.on("pointerdown", () => {
            this.showGraveyardPopup(player);
        });

        label.on("pointerdown", () => {
            this.showGraveyardPopup(player);
        });

        return panel;
    }

    showCardCollectionPopup(player, playerName, collectionName) {
        this.showDeckPopup(player, playerName, collectionName);
    }

    showGraveyardPopup(player) {
        this.showCardCollectionPopup(
            player,
            this.getPlayerName(player),
            "graveyard"
        );
    }

    showDeckPopup(player, playerName, collectionName = "deck", selection = null) {

        // El mazo del rival nunca se muestra.
        if (collectionName === "deck" && player !== this.player1) {
            return;
        }

        // Con una selección en curso no se abren otras ventanas de Mazo/Cementerio.
        if (this.searchPrompt && !selection) {
            return;
        }

        // Obtener las cartas de la colección seleccionada.
        const cards = player[collectionName] ?? [];

        // Determinar el nombre de la colección.
        const collectionLabel = collectionName === "deck"
            ? "MAZO"
            : "CEMENTERIO";

        // Cerrar la ventana anterior, si existe.
        this.closeDeckPopup?.();

        const popup = this.add.container(0, 0);
        this.deckPopup = popup;
        popup.setDepth(100);

        // Fondo de la ventana.
        const background = this.add.rectangle(
            800, 450,
            1600, 900,
            0x171923,
            0.98
        ).setStrokeStyle(2, 0x78839c);

        popup.add(background);

        // Área visible donde aparecerán las cartas.
        const viewX = 50;
        const viewY = 90;
        const viewWidth = 1500;
        const viewHeight = 720;

        // Contenedor que moveremos al desplazar el mazo.
        const cardsContainer = this.add.container(0, 0);
        popup.add(cardsContainer);

        // Crear las cartas en una cuadrícula de 6 columnas.
        const columns = 6;
        const cardWidth = 215;
        const cardHeight = 300;
        const horizontalGap = 20;
        const verticalGap = 15;

        const totalGridWidth =
            columns * cardWidth + (columns - 1) * horizontalGap;

        const startX = (1600 - totalGridWidth) / 2 + cardWidth / 2;
        const startY = viewY + cardHeight / 2;

        // Agrupar las cartas repetidas por nombre.
        const groupedDeck = new Map();

        cards.forEach((creature, deckIndex) => {

            // Modo selección: cada carta va sola. Visor normal: se agrupan las copias por nombre.
            const key = selection ? deckIndex : creature.name;

            if (groupedDeck.has(key)) {
                const group = groupedDeck.get(key);
                group.count++;
                group.indexes.push(deckIndex);
            } else {
                groupedDeck.set(key, {
                    creature: creature,
                    count: 1,
                    indexes: [deckIndex]
                });
            }
        });

        // Obtener una lista de cartas únicas.
        const uniqueCards = Array.from(groupedDeck.values());

        // Orden seleccionado por defecto.
        let sortMode = "Rareza";

        // Ordenar las cartas según la opción seleccionada.
        const getSortedCards = () => {
            const sortedCards = [...uniqueCards];

            switch (sortMode) {
                case "Rareza":
                    sortedCards.sort((a, b) =>
                        b.creature.rarity - a.creature.rarity ||
                        a.creature.name.localeCompare(b.creature.name, "es")
                    );
                    break;

                case "Alfabéticamente":
                    sortedCards.sort((a, b) =>
                        a.creature.name.localeCompare(b.creature.name, "es")
                    );
                    break;

                case "Cantidad":
                    sortedCards.sort((a, b) =>
                        b.count - a.count ||
                        a.creature.name.localeCompare(b.creature.name, "es")
                    );
                    break;
            }

            return sortedCards;
        };

        // Selección (evento ID 21): posiciones del Mazo, en el orden elegido.
        const picked = [];
        const pickedCount = entry => entry.indexes.filter(i => picked.includes(i)).length;
        let refreshSelectionUi = () => {};

        // Posición de cada carta dibujada (para saber sobre cuál se hizo clic derecho).
        const cardRects = [];

        // Dibujar las cartas según el orden seleccionado.
        const renderCards = () => {
            // Eliminar las cartas anteriores.
            cardsContainer.removeAll(true);
            cardRects.length = 0;

            const sortedCards = getSortedCards();

            sortedCards.forEach((entry, index) => {
                const creature = entry.creature;
                const count = entry.count;

                const column = index % columns;
                const row = Math.floor(index / columns);

                const x = startX + column * (cardWidth + horizontalGap);
                const y = startY + row * (cardHeight + verticalGap);

                cardRects.push({ creature, entry, x, y });

                const card = this.drawAnyCard(creature, x, y);

                // Mostrar el multiplicador si hay cartas repetidas.
                if (count > 1) {
                    const multiplierBackground = this.add.rectangle(
                        x + 84,
                        y + 136,
                        48,
                        28,
                        0x171923
                    ).setStrokeStyle(1, 0xffffff);

                    const multiplierText = this.add.text(
                        x + 84,
                        y + 136,
                        `x${count}`,
                        {
                            fontSize: "16px",
                            color: "#ffffff",
                            fontStyle: "bold",
                            align: "center"
                        }
                    ).setOrigin(0.5);

                    card.add([multiplierBackground, multiplierText]);
                }

                cardsContainer.add(card);

                // Marca de las cartas elegidas.
                if (selection && pickedCount(entry) > 0) {
                    cardsContainer.add([
                        this.add.rectangle(x, y, cardWidth + 10, cardHeight + 10)
                            .setStrokeStyle(6, 0xfacc15),
                        this.add.circle(x - 90, y - 140, 20, 0xfacc15),
                        this.add.text(x - 90, y - 140, String(picked.indexOf(entry.indexes[0]) + 1), {
                            fontSize: "22px", color: "#171923", fontStyle: "bold"
                        }).setOrigin(0.5)
                    ]);
                }
            });
        };

        // Dibujar las cartas inicialmente.
        renderCards();

        // Máscara: solo se ve lo que queda dentro del área de la ventana.
        const maskShape = this.make.graphics();
        maskShape.fillStyle(0xffffff);
        maskShape.fillRect(viewX, viewY, viewWidth, viewHeight);

        const mask = maskShape.createGeometryMask();
        cardsContainer.setMask(mask);

        // Calcular el contenido usando las cartas únicas que se dibujan.
        const rows = Math.ceil(uniqueCards.length / columns);
        const contentHeight = rows > 0
            ? rows * cardHeight + (rows - 1) * verticalGap
            : 0;

        const maxScroll = Math.max(0, contentHeight - viewHeight);
        let scrollY = 0;

        // Área que recibe la rueda del mouse.
        const scrollArea = this.add.rectangle(
            viewX + viewWidth / 2,
            viewY + viewHeight / 2,
            viewWidth,
            viewHeight,
            0xffffff,
            0
        ).setInteractive();

        popup.add(scrollArea);

        const toggleSelection = entry => {

            const free = entry.indexes.find(i => !picked.includes(i));

            if (free !== undefined && picked.length < selection.count) {
                picked.push(free);
            } else {

                // Sin lugar para otra: quita la última de este grupo que se eligió.
                const last = [...picked].reverse().find(i => entry.indexes.includes(i));

                if (last === undefined) {
                    this.showFloatingMessage(`Máximo ${selection.count} cartas.`, "#ff7777");
                    return;
                }

                picked.splice(picked.indexOf(last), 1);
            }

            renderCards();
            refreshSelectionUi();
        };

        scrollArea.on("pointerdown", (pointer) => {

            const hit = cardRects.find(rect =>
                Math.abs(pointer.x - rect.x) <= cardWidth / 2 &&
                Math.abs(pointer.y + scrollY - rect.y) <= cardHeight / 2
            );

            if (!hit) {
                return;
            }

            // Clic derecho: vista ampliada.
            if (pointer.rightButtonDown()) {
                this.showCardPreview(hit.creature, "creature");
                return;
            }

            if (selection) {
                toggleSelection(hit.entry);
            }
        });

        // Barra de desplazamiento.
        const scrollbarX = 1565;
        const scrollbarWidth = 12;

        const scrollbarTrack = this.add.rectangle(
            scrollbarX,
            viewY + viewHeight / 2,
            scrollbarWidth,
            viewHeight,
            0x252a38
        ).setStrokeStyle(1, 0x78839c);

        popup.add(scrollbarTrack);

        // El pulgar no puede ser más alto que la pista.
        const thumbHeight = contentHeight > 0
            ? Math.min(
                viewHeight,
                Math.max(40, viewHeight * (viewHeight / contentHeight))
            )
            : viewHeight;

        const thumbTravel = viewHeight - thumbHeight;

        const scrollbarThumb = this.add.rectangle(
            scrollbarX,
            viewY + thumbHeight / 2,
            scrollbarWidth,
            thumbHeight,
            0x78839c
        ).setInteractive({ useHandCursor: true });

        popup.add(scrollbarThumb);

        // Actualizar las cartas y la posición de la barra.
        const updateScroll = (newScrollY) => {
            scrollY = Phaser.Math.Clamp(newScrollY, 0, maxScroll);
            cardsContainer.y = -scrollY;

            const ratio = maxScroll > 0 ? scrollY / maxScroll : 0;

            scrollbarThumb.y =
                viewY + thumbHeight / 2 + ratio * thumbTravel;
        };

        // Controlar el arrastre de la barra.
        let isDraggingScrollbar = false;
        let dragOffsetY = 0;

        const onScrollbarPointerMove = (pointer) => {
            if (!isDraggingScrollbar) {
                return;
            }

            const minThumbY = viewY + thumbHeight / 2;
            const maxThumbY = viewY + viewHeight - thumbHeight / 2;

            const newThumbY = Phaser.Math.Clamp(
                pointer.y - dragOffsetY,
                minThumbY,
                maxThumbY
            );

            const ratio = thumbTravel > 0
                ? (newThumbY - minThumbY) / thumbTravel
                : 0;

            updateScroll(ratio * maxScroll);
        };

        const stopScrollbarDrag = () => {
            isDraggingScrollbar = false;
        };

        scrollbarThumb.on("pointerdown", (pointer) => {
            isDraggingScrollbar = true;
            dragOffsetY = pointer.y - scrollbarThumb.y;
        });

        this.input.on("pointermove", onScrollbarPointerMove);
        this.input.on("pointerup", stopScrollbarDrag);
        this.input.on("pointerupoutside", stopScrollbarDrag);

        // Fondo del encabezado, por encima de las cartas.
        const titleBackground = this.add.rectangle(
            800, 45,
            650, 50,
            0x171923
        );

        popup.add(titleBackground);

        // Encabezado, por encima de su fondo.
        const title = this.add.text(
            800, 45,
            selection
                ? `${selection.title} (${cards.length} cartas en ${collectionName === "deck" ? "el Mazo" : "el Cementerio"})`
                : `${playerName} — ${collectionLabel} (${cards.length} cartas)`,
            {
                fontSize: "22px",
                color: "#ffffff",
                fontStyle: "bold",
                align: "center"
            }
        ).setOrigin(0.5);

        popup.add(title);

        // Botón para abrir las opciones de ordenamiento.
        const sortButtonBackground = this.add.rectangle(
            1180, 45,
            46, 46,
            0x252a38
        ).setStrokeStyle(1, 0x78839c)
        .setInteractive({ useHandCursor: true });

        const sortButtonText = this.add.text(
            1180, 45,
            "☰",
            {
                fontSize: "25px",
                color: "#ffffff",
                fontStyle: "bold"
            }
        ).setOrigin(0.5);

        popup.add(sortButtonBackground);
        popup.add(sortButtonText);

        // Menú desplegable de ordenamiento.
        let sortMenu = null;

        sortButtonBackground.on("pointerdown", () => {

            // Si el menú ya está abierto, cerrarlo.
            if (sortMenu) {
                sortMenu.destroy();
                sortMenu = null;
                return;
            }

            sortMenu = this.add.container(0, 0);
            popup.add(sortMenu);

            // Fondo del menú.
            const menuBackground = this.add.rectangle(
                1180, 135,
                190, 160,
                0x171923
            ).setStrokeStyle(1, 0x78839c);

            sortMenu.add(menuBackground);

            // Opciones disponibles.
            const sortOptions = [
                "Rareza",
                "Alfabéticamente",
                "Cantidad"
            ];

            sortOptions.forEach((option, index) => {
                const optionY = 87 + index * 48;

                const optionBackground = this.add.rectangle(
                    1180, optionY,
                    178, 42,
                    sortMode === option ? 0x343b4c : 0x252a38
                ).setInteractive({ useHandCursor: true });

                const optionText = this.add.text(
                    1180, optionY,
                    option,
                    {
                        fontSize: "15px",
                        color: "#ffffff",
                        fontStyle: sortMode === option ? "bold" : "normal"
                    }
                ).setOrigin(0.5);

                sortMenu.add(optionBackground);
                sortMenu.add(optionText);

                optionBackground.on("pointerdown", () => {
                    // Cambiar el orden seleccionado.
                    sortMode = option;

                    // Cerrar el menú.
                    sortMenu.destroy();
                    sortMenu = null;

                    // Volver a dibujar las cartas.
                    renderCards();
                });
            });
        });

        scrollArea.on("wheel", (pointer, deltaX, deltaY) => {
            updateScroll(scrollY + deltaY);
        });

        // Fondo del botón para que se distinga del contenido.
        // const closeButtonBackground = this.add.rectangle(
        //     800, 855,
        //     150, 45,
        //     0x171923
        // ).setStrokeStyle(1, 0x78839c);

        // popup.add(closeButtonBackground);

        // Botón para cerrar.
        // const closeButton = this.add.text(
        //     800, 855,
        //     "[ Cerrar ]",
        //     {
        //         fontSize: "24px",
        //         color: "#ff9999"
        //     }
        // ).setOrigin(0.5).setInteractive({ useHandCursor: true });

        const closePopup = () => {
            this.input.off("pointermove", onScrollbarPointerMove);
            this.input.off("pointerup", stopScrollbarDrag);
            this.input.off("pointerupoutside", stopScrollbarDrag);

            popup.destroy();
            maskShape.destroy();

            if (this.deckPopup === popup) {
                this.deckPopup = null;
                this.closeDeckPopup = null;
            }
        };

        // Visor normal: botón Cerrar.
        if (!selection) {

            const closeButton = this.add.image(800, 855, "Botón Cerrar")
                .setDisplaySize(140, 50)
                .setInteractive({ useHandCursor: true });

            this.closeDeckPopup = closePopup;
            closeButton.on("pointerdown", closePopup);
            popup.add(closeButton);
            return;
        }

        // Modo selección: no se puede cerrar (closeAllPopups no lo toca).
        this.closeDeckPopup = () => {};

        const clearButton = this.add.rectangle(540, 855, 160, 46, 0x475569)
            .setStrokeStyle(1, 0xffffff)
            .setInteractive({ useHandCursor: true });

        const clearText = this.add.text(540, 855, "LIMPIAR", {
            fontSize: "18px", color: "#ffffff", fontStyle: "bold"
        }).setOrigin(0.5);

        const confirmButton = this.add.rectangle(800, 855, 280, 50, 0x475569)
            .setStrokeStyle(2, 0xffffff)
            .setInteractive({ useHandCursor: true });

        const confirmText = this.add.text(800, 855, "", {
            fontSize: "20px", color: "#ffffff", fontStyle: "bold"
        }).setOrigin(0.5);

        const counterText = this.add.text(1080, 855, "", {
            fontSize: "18px", color: "#ffffff"
        }).setOrigin(0.5);

        popup.add([clearButton, clearText, confirmButton, confirmText, counterText]);

        refreshSelectionUi = () => {
            counterText.setText(`Seleccionadas: ${picked.length}/${selection.count}`);
            confirmText.setText(picked.length > 0
                ? (selection.confirmLabel ?? "AÑADIR A LA MANO")
                : (selection.noneLabel ?? "NO TOMAR NINGUNA"));
            confirmButton.setFillStyle(picked.length > 0 ? 0x16a34a : 0x475569);
        };

        clearButton.on("pointerdown", () => {
            picked.length = 0;
            renderCards();
            refreshSelectionUi();
        });

        confirmButton.on("pointerdown", () => {

            const indexes = [...picked];

            closePopup();
            this.closeDeckPopup = null;

            selection.onConfirm(indexes);
        });

        refreshSelectionUi();
    }
}

function getDurabilityColor(currentDurability, maxDurability) {
    if (currentDurability <= 1 || currentDurability / maxDurability <= 0.2) {
        return 0xff0000; // Rojo
    }

    if (currentDurability / maxDurability <= 0.5) {
        return 0xffff00; // Amarillo
    }

    return 0x00ff00; // Verde
}

function drawDurabilityBar(scene, x, y, width, height, current, max) {
    if (max == null || max <= 0 || current == null) {
        return null;
    }

    const ratio = Phaser.Math.Clamp(current / max, 0, 1);
    const color = getDurabilityColor(current, max);

    // Crear el gráfico sin agregarlo directamente a la escena.
    const bar = scene.make.graphics({ x: 0, y: 0, add: false });

    // Fondo de la barra.
    bar.fillStyle(0x333333, 1);
    bar.fillRect(x, y, width, height);

    // Durabilidad restante.
    bar.fillStyle(color, 1);
    bar.fillRect(x, y, width * ratio, height);

    return bar;
}

// Métodos de GameScene que dibujan cartas. Otras escenas (constructor de mazos)
// los toman prestados con: Scene.prototype[nombre] = GameScene.prototype[nombre].
export const CARD_DRAWING_METHODS = [
    "drawCreatureCard",
    "drawUtilityCard",
    "drawAnyCard",
    "fitText",
    "createStatusIcons",
    "getCreatureDisplayStats",
    "getCreatureDisplayProduction",
    "showCardPreview",
    "hideCardPreview"
];