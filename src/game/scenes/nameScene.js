import Phaser from "phaser";
import { DECK_OPTIONS } from "../decks";
import { listDecks, validateDeck } from "../deckStore.js";
import { gameVersion } from "./menuScene.js";
import { loadCreatures } from "../creatures/loadCreatures.js";
import { loadUtilities } from "../utilities/loadUtilities.js";

const MAX_NAME_LENGTH = 12;

export class NameScene extends Phaser.Scene {

    constructor() {
        super("NameScene");
    }

    create() {

        this.cameras.main.setBackgroundColor("#171923");

        this.names = ["", ""];
        this.activeField = 0;
        this.cursorOn = true;

        this.add.text(800, 250, "NOMBRE DE LOS JUGADORES", {
            fontSize: "44px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        // this.add.text(800, 262, "Escribe un nombre (máximo 12 letras). Tab o clic para cambiar de campo.", {
        //     fontSize: "16px",
        //     color: "#cbd5e1"
        // }).setOrigin(0.5);

        this.fields = [0, 1].map(index => this.createField(index, 380 + index * 120));

        // Mazo elegido por cada jugador (por defecto, el procedural).
        const defaultDeck = { id: DECK_OPTIONS[0].id, name: DECK_OPTIONS[0].name, saved: null };
        this.choices = [{ ...defaultDeck }, { ...defaultDeck }];
        this.catalog = null;
        this.deckMenu = null;

        this.deckSelectors = [0, 1].map(index => this.createDeckSelector(index, 380 + index * 120));
        this.refreshDeckSelectors();
        this.loadCatalog();

        this.createButton(800, 650, "COMENZAR", true, () => this.startGame());
        this.createButton(800, 725, "VOLVER", false, () => this.scene.start("MenuScene"));

        this.add.text(60, 880, gameVersion, {
            fontSize: "24px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        this.message = this.add.text(800, 580, "", {
            fontSize: "15px",
            color: "#ff7777"
        }).setOrigin(0.5);

        // Parpadeo a lo tilín
        // this.time.addEvent({
        //     delay: 500,
        //     loop: true,
        //     callback: () => {
        //         this.cursorOn = !this.cursorOn;
        //         this.refreshFields();
        //     }
        // });

        // Evitar que Tab y Retroceso afecten a la página.
        this.input.keyboard.addCapture("TAB,BACKSPACE");
        this.input.keyboard.on("keydown", this.handleKey, this);

        this.events.once("shutdown", () => {
            this.input.keyboard.off("keydown", this.handleKey, this);
            this.input.keyboard.removeCapture("TAB,BACKSPACE");
        });

        this.refreshFields();
    }

    createField(index, y) {

        this.add.text(550, y - 42, `JUGADOR ${index + 1}`, {
            fontSize: "14px",
            color: "#94a3b8",
            fontStyle: "bold"
        });

        const box = this.add.rectangle(800, y, 500, 56, 0x252a38)
            .setInteractive({ useHandCursor: true });

        const text = this.add.text(560, y, "", {
            fontSize: "24px",
            color: "#ffffff"
        }).setOrigin(0, 0.5);

        box.on("pointerdown", () => {
            this.activeField = index;
            this.refreshFields();
        });

        return { box, text };
    }

    // ------------------------------------------------------------------
    // MAZOS
    // ------------------------------------------------------------------

    async loadCatalog() {

        try {
            const [creatures, utilities] = await Promise.all([loadCreatures(), loadUtilities()]);
            this.catalog = { creatures, utilities };
        } catch (error) {
            console.error("No se pudo cargar el catálogo:", error);
            this.catalog = { creatures: [], utilities: [] };
        }
    }

    // Prearmados + guardados que cumplen todas las reglas.
    getDeckOptions() {

        const presets = DECK_OPTIONS.map(deck => ({ id: deck.id, name: deck.name, saved: null }));

        const saved = this.catalog
            ? listDecks()
                .filter(deck => validateDeck(deck, this.catalog.creatures, this.catalog.utilities).valid)
                .map(deck => ({ id: `saved:${deck.id}`, name: deck.name, saved: deck }))
            : [];

        return [...presets, ...saved];
    }

    shorten(text, max) {
        return text.length > max ? `${text.slice(0, max - 1)}…` : text;
    }

    createDeckSelector(index, y) {

        const x = 1190;

        // this.add.text(1070, y - 42, "MAZO", {
        //     fontSize: "14px",
        //     color: "#94a3b8",
        //     fontStyle: "bold"
        // });

        const button = this.add.rectangle(x, y, 240, 56, 0x343b4c)
            .setInteractive({ useHandCursor: true });

        const text = this.add.text(x, y, "", {
            fontSize: "16px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        button.on("pointerover", () => button.setFillStyle(0x4a5368));
        button.on("pointerout", () => button.setFillStyle(0x343b4c));
        button.on("pointerdown", () => this.toggleDeckMenu(index, x, y));

        return { button, text };
    }

    refreshDeckSelectors() {

        this.deckSelectors.forEach((selector, index) => {

            const choice = this.choices[index];
            const label = choice.saved ? `★ ${choice.name}` : choice.name;

            selector.text.setText(`${this.shorten(label, 20)} ▼`);
        });
    }

    closeDeckMenu() {
        this.deckMenu?.container.destroy();
        this.deckMenu = null;
    }

    // Lista desplegable bajo el botón del jugador: prearmados y, debajo, guardados (★).
    toggleDeckMenu(index, x, y) {

        const openedFor = this.deckMenu?.index;

        this.closeDeckMenu();

        // Un segundo clic en el mismo botón solo cierra el menú.
        if (openedFor === index) {
            return;
        }

        const container = this.add.container(0, 0);
        this.deckMenu = { index, container };

        const options = this.getDeckOptions();

        options.forEach((option, row) => {

            const optionY = y + 46 + row * 38;
            const selected = this.choices[index].id === option.id;

            const rect = this.add.rectangle(x, optionY, 240, 34, selected ? 0x343b4c : 0x252a38)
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

            rect.on("pointerdown", () => {
                this.choices[index] = option;
                this.closeDeckMenu();
                this.refreshDeckSelectors();
            });

            container.add([rect, label]);
        });

        if (!options.some(option => option.saved)) {

            container.add(this.add.text(x, y + 46 + options.length * 38, "Sin mazos válidos guardados", {
                fontSize: "13px",
                color: "#94a3b8"
            }).setOrigin(0.5));
        }
    }

    createButton(x, y, label, primary, onClick) {

        const button = this.add.rectangle(
            x, y,
            300, 56,
            0x343b4c
        ).setInteractive({ useHandCursor: true });

        this.add.text(x, y, label, {
            fontSize: "20px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        button.on("pointerover", () => button.setFillStyle(0x4a5368));
        button.on("pointerout", () => button.setFillStyle(0x343b4c));
        button.on("pointerdown", onClick);
    }

    handleKey(event) {

        const index = this.activeField;

        if (event.key === "Tab") {
            this.activeField = 1 - index;
        }
        else if (event.key === "Enter") {
            if (index === 0) {
                this.activeField = 1;
            } else {
                this.startGame();
                return;
            }
        }
        else if (event.key === "Backspace") {
            this.names[index] = this.names[index].slice(0, -1);
        }
        else if (
            event.key.length === 1 &&
            !event.ctrlKey &&
            !event.metaKey &&
            this.names[index].length < MAX_NAME_LENGTH
        ) {
            this.names[index] += event.key;
        }

        this.cursorOn = true;
        this.message.setText("");
        this.refreshFields();
    }

    refreshFields() {

        this.fields.forEach((field, index) => {

            const isActive = index === this.activeField;
            const value = this.names[index];

            if (value === "" && !(isActive && this.cursorOn)) {
                field.text
                    .setText(`Jugador ${index + 1}`)
                    .setColor("#78839c");
                return;
            }

            field.text
                .setText(value + (isActive && this.cursorOn ? "|" : ""))
                .setColor("#ffffff");
        });
    }

    startGame() {

        // Si se deja vacío, se usa el nombre por defecto.
        const playerNames = this.names.map(
            (name, index) => name.trim() || `Jugador ${index + 1}`
        );

        if (playerNames[0].toLowerCase() === playerNames[1].toLowerCase()) {
            this.message.setText("Los dos jugadores no pueden tener el mismo nombre.");
            return;
        }

        // Prearmado: su id. Guardado: la lista de cartas (como en online).
        const decks = this.choices.map(choice => choice.saved
            ? {
                name: choice.saved.name,
                creatures: choice.saved.creatures,
                utilities: choice.saved.utilities
            }
            : choice.id
        );

        this.scene.start("GameScene", { playerNames, decks });
    }
}