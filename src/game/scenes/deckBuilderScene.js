import Phaser from "phaser";
import {
    GameScene, CARD_DRAWING_METHODS, getUtilityImageKey, getUtilityImagePath
} from "./gameScene.js";
import { loadCreatures } from "../creatures/loadCreatures.js";
import { loadUtilities } from "../utilities/loadUtilities.js";
import { BANNED_CREATURES, BANNED_UTILITIES } from "../generateDeck.js";
import {
    DECK_RULES, listDecks, getDeck, saveDeck, deleteDeck, duplicateDeck,
    exportDeck, importDeck, validateDeck
} from "../deckStore.js";

const RARITY_COLORS = [0xffffff, 0x60F048, 0x3BA1FF, 0xa335ee, 0xFFE200];
const RARITY_NAMES = ["Común", "Poco Común", "Raro", "Épico", "Legendario"];
const CREATURE_TYPES = ["Terrestre", "Aéreo", "Acuático"];
const UTILITY_TYPES = ["Terreno", "Evento", "Consumible"];
// Textura de cada recurso, en el orden de creature.production.
const RESOURCE_ICONS = ["Madera", "Piedra", "Piel", "Metal", "Polímero", "Bayas", "Carne", "Huevo"];
// Escala de la carta que aparece al pasar el cursor (el catálogo las dibuja a 0.5; el clic derecho, a 2.5).
const HOVER_CARD_SCALE = 1.5;

export class DeckBuilderScene extends Phaser.Scene {

    constructor() {
        super("DeckBuilderScene");
    }

    // Mismos íconos y fondos que el juego.
    preload() {
        GameScene.prototype.preload.call(this);
    }

    async create() {

        this.cameras.main.setBackgroundColor("#171923");
        this.input.mouse?.disableContextMenu();

        this.cleanups = [];
        this.view = null;
        this.popup = null;

        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.clearView());

        const loading = this.add.text(800, 450, "Cargando cartas...", {
            fontSize: "28px",
            color: "#ffffff"
        }).setOrigin(0.5);

        try {
            await this.loadCatalog();
        } catch (error) {

            console.error(error);

            loading.setText(`No se pudieron cargar las cartas.\n${error.message}`).setColor("#ff7777");

            const holder = this.add.container(0, 0);
            this.button(holder, 800, 560, 240, 50, "VOLVER", () => this.scene.start("MenuScene"));
            return;
        }

        // La escena pudo cerrarse mientras cargaba.
        if (!this.sys.isActive()) {
            return;
        }

        loading.destroy();
        this.showDeckList();
    }

    // Criaturas y utilidades del catálogo, con sus imágenes cargadas.
    async loadCatalog() {

        const [creatures, utilities] = await Promise.all([loadCreatures(), loadUtilities()]);

        // Las listas completas sirven para validar; las filtradas, para el catálogo.
        this.allCreatures = creatures;
        this.allUtilities = utilities;
        this.creatures = creatures.filter(card => !BANNED_CREATURES.has(card.name));
        this.utilities = utilities.filter(card => !BANNED_UTILITIES.has(card.name));

        for (const creature of this.creatures) {
            if (!this.textures.exists(creature.name)) {
                this.load.image(creature.name, `/assets/creatures/${creature.name}.png`);
            }
        }

        for (const utility of this.utilities) {

            const key = getUtilityImageKey(utility);
            const path = getUtilityImagePath(utility);

            if (path && !this.textures.exists(key)) {
                this.load.image(key, path);
            }
        }

        if (this.load.list.size > 0) {
            await new Promise(resolve => {
                this.load.once("complete", resolve);
                this.load.start();
            });
        }
    }

    // --------------------------------------------------
    // UTILIDADES DE INTERFAZ
    // --------------------------------------------------

    // Destruye la vista actual y todo lo que dejó registrado (listeners, máscaras).
    clearView() {

        for (const cleanup of this.cleanups ?? []) {
            cleanup();
        }

        this.cleanups = [];

        this.hideCardPreview?.();
        this.hideHoverCard();

        this.popup?.destroy();
        this.popup = null;

        this.view?.destroy();
        this.view = null;
    }

    // Botón rectangular. Si recibe `viewport`, ignora clics fuera de él
    // (las cartas y botones recortados por una máscara siguen siendo "clicables").
    button(parent, x, y, width, height, label, onClick, options = {}) {

        const { enabled = true, fontSize = 18, strokeColor = 0x78839c, viewport = null } = options;

        const rect = this.add.rectangle(x, y, width, height, enabled ? 0x343b4c : 0x252a38);
            // .setStrokeStyle(2, enabled ? strokeColor : 0x3a4152);

        const text = this.add.text(x, y, label, {
            fontSize: `${fontSize}px`,
            color: enabled ? "#ffffff" : "#78839c",
            fontStyle: "bold"
        }).setOrigin(0.5);

        parent.add([rect, text]);

        if (enabled) {

            rect.setInteractive({ useHandCursor: true });

            rect.on("pointerover", () => rect.setFillStyle(0x4a5368));
            rect.on("pointerout", () => rect.setFillStyle(0x343b4c));

            rect.on("pointerdown", (pointer) => {

                if (pointer.rightButtonDown()) {
                    return;
                }

                if (viewport && !viewport.contains(pointer.x, pointer.y)) {
                    return;
                }

                // En el siguiente fotograma: onClick puede destruir este mismo botón.
                this.time.delayedCall(0, onClick);
            });
        }

        return { rect, text };
    }

    // Zona con desplazamiento: rueda del mouse y barra lateral arrastrable.
    // Lo que se agregue a `content` usa coordenadas normales de pantalla.
    createScroll(parent, x, y, width, height) {

        const viewport = new Phaser.Geom.Rectangle(x, y, width, height);

        const content = this.add.container(0, 0);
        parent.add(content);

        const maskShape = this.make.graphics();
        maskShape.fillStyle(0xffffff);
        maskShape.fillRect(x, y, width, height);
        content.setMask(maskShape.createGeometryMask());

        const barX = x + width + 14;

        parent.add(
            this.add.rectangle(barX, y + height / 2, 12, height, 0x252a38)
                .setStrokeStyle(1, 0x78839c)
        );

        // El pulgar mide 100 de alto y se estira con la escala.
        const thumb = this.add.rectangle(barX, y + 50, 12, 100, 0x78839c)
            .setInteractive({ useHandCursor: true });

        parent.add(thumb);

        const state = { scrollY: 0, contentHeight: 0, thumbHeight: height };

        const maxScroll = () => Math.max(0, state.contentHeight - height);

        const update = (value) => {

            state.scrollY = Phaser.Math.Clamp(value, 0, maxScroll());
            content.y = -state.scrollY;

            const travel = height - state.thumbHeight;
            const ratio = maxScroll() > 0 ? state.scrollY / maxScroll() : 0;

            thumb.y = y + state.thumbHeight / 2 + ratio * travel;
        };

        const setContentHeight = (contentHeight) => {

            state.contentHeight = contentHeight;
            state.thumbHeight = contentHeight > height
                ? Math.max(40, height * (height / contentHeight))
                : height;

            thumb.setScale(1, state.thumbHeight / 100);
            thumb.setVisible(contentHeight > height);

            update(state.scrollY);
        };

        let dragging = false;
        let dragOffset = 0;

        thumb.on("pointerdown", (pointer) => {
            dragging = true;
            dragOffset = pointer.y - thumb.y;
        });

        const onMove = (pointer) => {

            if (!dragging) {
                return;
            }

            const minY = y + state.thumbHeight / 2;
            const travel = height - state.thumbHeight;
            const newY = Phaser.Math.Clamp(pointer.y - dragOffset, minY, minY + travel);
            const ratio = travel > 0 ? (newY - minY) / travel : 0;

            update(ratio * maxScroll());
        };

        const stop = () => {
            dragging = false;
        };

        const onWheel = (pointer, over, deltaX, deltaY) => {

            if (viewport.contains(pointer.x, pointer.y)) {
                update(state.scrollY + deltaY);
            }
        };

        this.input.on("pointermove", onMove);
        this.input.on("pointerup", stop);
        this.input.on("pointerupoutside", stop);
        this.input.on("wheel", onWheel);

        this.cleanups.push(() => {
            this.input.off("pointermove", onMove);
            this.input.off("pointerup", stop);
            this.input.off("pointerupoutside", stop);
            this.input.off("wheel", onWheel);
            maskShape.destroy();
        });

        return {
            content,
            viewport,
            setContentHeight,
            reset: () => update(0)
        };
    }

    // Aviso breve en el centro de la pantalla.
    flash(text, color = "#ffffff") {

        this.message?.destroy();

        const message = this.add.text(800, 450, text, {
            fontSize: "18px",
            color,
            backgroundColor: "#171923",
            padding: { x: 12, y: 8 }
        }).setOrigin(0.5).setDepth(2000);

        this.message = message;

        this.tweens.add({
            targets: message,
            alpha: 0,
            delay: 1400,
            duration: 500,
            onComplete: () => message.destroy()
        });
    }

    // Carta ampliada mientras el cursor está encima. Va fuera de las zonas con máscara
    // para que no se recorte; "owner" y "key" evitan que el "pointerout" de una carta
    // borre la ampliación de la siguiente.
    showHoverCard(item, x, y, owner, key) {

        this.hideHoverCard();

        const card = this.drawAnyCard(item, 0, 0)
            .setScale(HOVER_CARD_SCALE)
            .setDepth(900);

        // Mantener la carta completa dentro de la pantalla.
        const halfWidth = 215 * HOVER_CARD_SCALE / 2;
        const halfHeight = 300 * HOVER_CARD_SCALE / 2;

        card.setPosition(
            Phaser.Math.Clamp(x, halfWidth + 8, 1600 - halfWidth - 8),
            Phaser.Math.Clamp(y, halfHeight + 8, 900 - halfHeight - 8)
        );

        // Textos más nítidos al ampliarse.
        card.each(child => {
            if (child instanceof Phaser.GameObjects.Text) {
                child.setResolution(2);
            }
        });

        this.hoverCard = card;
        this.hoverOwner = owner;
        this.hoverKey = key;
    }

    // Sin argumentos la quita siempre; con owner/key solo si esa es la que la abrió.
    hideHoverCard(owner = null, key = null) {

        if (owner && this.hoverOwner !== owner) {
            return;
        }

        if (key && this.hoverKey !== key) {
            return;
        }

        this.hoverCard?.destroy();
        this.hoverCard = null;
        this.hoverOwner = null;
        this.hoverKey = null;
    }

    confirm(text, yesLabel, onYes) {

        this.popup?.destroy();

        const popup = this.add.container(0, 0).setDepth(1200);
        this.popup = popup;

        popup.add([
            this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.6).setInteractive(),
            this.add.rectangle(800, 450, 520, 200, 0x171923, 0.98)
                .setStrokeStyle(2, 0x78839c)
                .setInteractive(),
            this.add.text(800, 410, text, {
                fontSize: "18px",
                color: "#ffffff",
                align: "center",
                wordWrap: { width: 480 }
            }).setOrigin(0.5)
        ]);

        const close = () => {
            popup.destroy();

            if (this.popup === popup) {
                this.popup = null;
            }
        };

        this.button(popup, 700, 490, 180, 44, yesLabel, () => {
            close();
            onYes();
        }, { strokeColor: 0xff7777 });

        this.button(popup, 900, 490, 180, 44, "CANCELAR", close);
    }

    // --------------------------------------------------
    // LISTA DE MAZOS
    // --------------------------------------------------

    showDeckList() {

        this.clearView();

        const view = this.add.container(0, 0);
        this.view = view;

        const decks = listDecks();
        const full = decks.length >= DECK_RULES.maxDecks;

        // Primero la zona con desplazamiento y sus franjas; lo demás se dibuja encima.
        const scroll = this.createScroll(view, 200, 220, 1200, 570);
        this.addCovers(view, { x: 0, y: 0, width: 1600, height: 900 }, scroll.viewport, 0x171923);

        view.add([
            this.add.text(800, 60, "MIS MAZOS", {
                fontSize: "44px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5),

            this.add.text(800, 108, `${decks.length}/${DECK_RULES.maxDecks} mazos guardados`, {
                fontSize: "18px",
                color: "#94a3b8"
            }).setOrigin(0.5)
        ]);

        this.button(view, 640, 160, 300, 50, "+ NUEVO MAZO", () => this.startEditor(null), { enabled: !full });
        this.button(view, 960, 160, 300, 50, "IMPORTAR JSON", () => this.importFromPrompt(), { enabled: !full });

        if (full) {
            view.add(this.add.text(800, 198, "Llegaste al límite de mazos: elimina uno para crear o importar otro.", {
                fontSize: "14px",
                color: "#facc15"
            }).setOrigin(0.5));
        }

        this.button(view, 800, 850, 240, 50, "VOLVER", () => this.scene.start("MenuScene"));

        const rowStep = 72;

        if (decks.length === 0) {

            scroll.content.add(this.add.text(800, 320, "Aún no tienes mazos guardados.\nCrea uno nuevo o importa uno con JSON.", {
                fontSize: "22px",
                color: "#94a3b8",
                align: "center"
            }).setOrigin(0.5));

            return;
        }

        decks.forEach((deck, index) => {

            const y = 220 + 36 + index * rowStep;
            const { valid, errors } = validateDeck(deck, this.allCreatures, this.allUtilities);

            const creatureTotal = Object.values(deck.creatures).reduce((sum, n) => sum + n, 0);
            const utilityTotal = Object.values(deck.utilities).reduce((sum, n) => sum + n, 0);

            const name = this.add.text(222, y - 12, deck.name, {
                fontSize: "22px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0, 0.5);

            this.fitText(name, 380);

            scroll.content.add([
                this.add.rectangle(800, y, 1200, 64, 0x252a38).setStrokeStyle(1, 0x78839c),
                name,
                this.add.text(222, y + 15, `${creatureTotal + utilityTotal} cartas · ${creatureTotal} criaturas · ${utilityTotal} utilidades`, {
                    fontSize: "14px",
                    color: "#94a3b8"
                }).setOrigin(0, 0.5),
                this.add.text(640, y, valid ? "✔" : `✖ ${errors.length} problema${errors.length === 1 ? "" : "s"}`, {
                    fontSize: "16px",
                    color: valid ? "#7CFC90" : "#ff7777",
                    fontStyle: "bold"
                }).setOrigin(0.5)
            ]);

            const options = { fontSize: 15, viewport: scroll.viewport };

            this.button(scroll.content, 900, y, 100, 40, "EDITAR", () => this.startEditor(deck.id), options);

            this.button(scroll.content, 1010, y, 110, 40, "DUPLICAR", () => {
                const result = duplicateDeck(deck.id);
                this.flash(result.message, result.success ? "#7CFC90" : "#ff7777");
                this.showDeckList();
            }, options);

            this.button(scroll.content, 1130, y, 110, 40, "EXPORTAR", () => this.exportToClipboard(deck), options);

            this.button(scroll.content, 1250, y, 110, 40, "ELIMINAR", () => {
                this.confirm(`¿Eliminar "${deck.name}"?\nNo se puede deshacer.`, "ELIMINAR", () => {
                    const result = deleteDeck(deck.id);
                    this.flash(result.message, result.success ? "#7CFC90" : "#ff7777");
                    this.showDeckList();
                });
            }, { ...options, strokeColor: 0xff7777 });
        });

        scroll.setContentHeight(decks.length * rowStep);
    }

    async exportToClipboard(deck) {

        const json = exportDeck(deck);

        try {
            await navigator.clipboard.writeText(json);
            this.flash("JSON copiado al portapapeles.", "#7CFC90");
        } catch {
            // Sin permiso para el portapapeles: se muestra para copiarlo a mano.
            window.prompt("Copia el JSON del mazo (Ctrl+C):", json);
        }
    }

    importFromPrompt() {

        const text = window.prompt("Pega aquí el JSON del mazo:");

        if (text === null || !text.trim()) {
            return;
        }

        const result = importDeck(text);

        this.flash(result.success ? "Mazo importado." : result.message, result.success ? "#7CFC90" : "#ff7777");

        if (result.success) {
            this.showDeckList();
        }
    }

    // --------------------------------------------------
    // EDITOR DE MAZO
    // --------------------------------------------------

    startEditor(id) {

        const existing = id ? getDeck(id) : null;

        if (id && !existing) {
            this.flash("Ese mazo ya no existe.", "#ff7777");
            this.showDeckList();
            return;
        }

        // Se edita una copia: nada se guarda hasta pulsar GUARDAR.
        this.draft = existing
            ? {
                id: existing.id,
                name: existing.name,
                creatures: { ...existing.creatures },
                utilities: { ...existing.utilities }
            }
            : {
                id: null,
                name: `Mazo ${listDecks().length + 1}`,
                creatures: {},
                utilities: {}
            };

        this.dirty = false;
        this.filters = {
            tab: "creatures",
            rarity: null,
            type: null,
            family: null,
            habitat: null,
            resources: []      // índices de producción (posición en RESOURCE_ICONS)
        };

        this.showEditor();
    }

    showEditor() {

        this.clearView();

        const view = this.add.container(0, 0);
        this.view = view;

        // ---------------- 1. Zonas con desplazamiento (lo demás se dibuja encima) ----------------
        this.catalogScroll = this.createScroll(view, 30, 180, 1010, 620);
        this.addCovers(view, { x: 0, y: 0, width: 1075, height: 900 }, this.catalogScroll.viewport, 0x171923);

        // Fondo del panel (sin borde: el borde se dibuja al final, por encima de las franjas).
        view.add(this.add.rectangle(1325, 480, 500, 750, 0x1c202c));

        this.listScroll = this.createScroll(view, 1095, 150, 450, 470);

        // Franjas dentro del panel (color del panel)...
        this.addCovers(view, { x: 1075, y: 105, width: 500, height: 750 }, this.listScroll.viewport, 0x1c202c);

        // ...y fuera del panel, hasta los bordes de la pantalla (color del fondo):
        // las filas que sobran también se asoman por arriba y por abajo del recuadro.
        view.add([
            this.add.rectangle(1075, 0, 525, 105, 0x171923).setOrigin(0, 0),
            this.add.rectangle(1075, 855, 525, 45, 0x171923).setOrigin(0, 0)
        ]);

        // Borde del panel, por encima de todo lo anterior.
        view.add(this.add.rectangle(1325, 480, 500, 750).setStrokeStyle(1, 0x78839c));

        // ---------------- 2. Encabezado ----------------
        this.button(view, 110, 40, 170, 46, "← VOLVER", () => this.leaveEditor());
        this.button(view, 1270, 40, 170, 46, "EXPORTAR", () => this.exportToClipboard(this.draft));
        this.button(view, 1470, 40, 190, 46, "GUARDAR", () => this.saveDraft(), { strokeColor: 0x7CFC90 });

        this.nameText = this.add.text(700, 26, "", {
            fontSize: "26px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5).setInteractive({ useHandCursor: true });

        this.nameText.on("pointerdown", (pointer) => {
            if (!pointer.rightButtonDown()) {
                this.time.delayedCall(0, () => this.renameDeck());
            }
        });

        // Contador de cartas: [reverso] actual / máximo (las posiciones se calculan en refreshEditor).
        const counterY = 62;

        this.countIcon = this.add.image(0, counterY, "Reverso Carta").setDisplaySize(20, 28);

        this.countCurrent = this.add.text(0, counterY, "", {
            fontSize: "22px",
            fontStyle: "bold"
        }).setOrigin(0, 0.5);

        this.countMax = this.add.text(0, counterY, "", {
            fontSize: "22px",
            color: "#94a3b8",
            fontStyle: "bold"
        }).setOrigin(0, 0.5);

        this.countExtra = this.add.text(0, counterY, "", {
            fontSize: "15px",
            color: "#cbd5e1"
        }).setOrigin(0, 0.5);

        view.add([this.nameText, this.countIcon, this.countCurrent, this.countMax, this.countExtra]);

        this.buildFilters();

        view.add(this.add.text(535, 830, "Clic en una carta: añadir  ·  Clic en la lista: quitar  ·  Clic derecho: ampliar", {
            fontSize: "14px",
            color: "#94a3b8"
        }).setOrigin(0.5));

        // ---------------- 3. Panel del mazo (títulos y estado, encima de las franjas) ----------------
        view.add(this.add.text(1325, 128, "CARTAS DEL MAZO", {
            fontSize: "18px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5));

        this.statusLayer = this.add.container(0, 0);
        view.add(this.statusLayer);

        // Al desplazar con la rueda, la carta bajo el cursor cambia: se quita la ampliación.
        const hideOnWheel = () => this.hideHoverCard();

        this.input.on("wheel", hideOnWheel);
        this.cleanups.push(() => this.input.off("wheel", hideOnWheel));

        this.renderCatalog();
        this.refreshEditor();
    }

    // Pestañas y filtros del catálogo.
    buildFilters() {

        this.filterLayer?.destroy();

        const layer = this.add.container(0, 0);
        this.filterLayer = layer;
        this.view.add(layer);

        const filters = this.filters;

        const chip = (x, y, width, label, active, color, onClick) => {

            const rect = this.add.rectangle(x, y, width, 30, active ? 0x4a5368 : 0x252a38)
                // .setStrokeStyle(2, active ? color : 0x3a4152)
                .setInteractive({ useHandCursor: true });

            const text = this.add.text(x, y, label, {
                fontSize: "13px",
                color: active ? "#ffffff" : "#94a3b8",
                fontStyle: "bold"
            }).setOrigin(0.5);

            rect.on("pointerdown", (pointer) => {
                if (!pointer.rightButtonDown()) {
                    this.time.delayedCall(0, onClick);
                }
            });

            layer.add([rect, text]);
        };

        const apply = () => {
            this.buildFilters();
            this.renderCatalog();
        };

        // Pestañas.
        chip(110, 115, 170, "CRIATURAS", filters.tab === "creatures", 0x7CFC90, () => {
            filters.tab = "creatures";
            filters.type = null;
            apply();
        });

        chip(295, 115, 170, "UTILIDADES", filters.tab === "utilities", 0x7CFC90, () => {
            filters.tab = "utilities";
            filters.type = null;
            apply();
        });

        // Rareza.
        const rarities = [[null, "Todas", 0x78839c], ...RARITY_NAMES.map((name, i) => [i, name, RARITY_COLORS[i]])];

        rarities.forEach(([value, label, color], index) => {
            chip(470 + index * 106, 115, 100, label, filters.rarity === value, color, () => {
                filters.rarity = value;
                apply();
            });
        });

        // Tipo.
        if (filters.tab === "creatures") {

            // Un botón abre la ventana de filtros; al lado, un resumen de lo activo.
            const active = [
                filters.type,
                filters.family,
                filters.habitat,
                ...filters.resources.map(index => RESOURCE_ICONS[index])
            ].filter(Boolean);

            chip(110, 152, 125, active.length ? `FILTROS (${active.length})` : "FILTROS",
                active.length > 0, 0x7CFC90, () => this.openFilterPopup());

            if (active.length > 0) {

                chip(245, 152, 100, "LIMPIAR", false, 0x78839c, () => {
                    filters.type = null;
                    filters.family = null;
                    filters.habitat = null;
                    filters.resources = [];
                    apply();
                });

                layer.add(this.add.text(310, 152, active.join("  ·  "), {
                    fontSize: "13px",
                    color: "#cbd5e1",
                    wordWrap: { width: 720 }
                }).setOrigin(0, 0.5));
            }

        } else {

            [[null, "Todos"], ...UTILITY_TYPES.map(type => [type, type])].forEach(([value, label], index) => {
                chip(110 + index * 135, 152, 125, label, filters.type === value, 0x78839c, () => {
                    filters.type = value;
                    apply();
                });
            });
        }
    }

    copyLimit(kind, item) {
        return kind === "creatures"
            ? (DECK_RULES.copiesByRarity[item.rarity] ?? 1)
            : DECK_RULES.maxCopiesUtility;
    }

    // Valores distintos de un campo de las criaturas del catálogo (familias, hábitats...).
    uniqueValues(field) {
        return [...new Set(this.creatures.map(card => card[field]).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, "es"));
    }

    // ¿La carta pasa los filtros actuales?
    passesFilters(card) {

        const f = this.filters;

        if (f.rarity !== null && card.rarity !== f.rarity) return false;
        if (f.type && card.type !== f.type) return false;

        if (f.tab !== "creatures") return true;

        if (f.family && card.family !== f.family) return false;
        if (f.habitat && card.habitat !== f.habitat) return false;

        return f.resources.every(index => Number(card.production?.[index]) > 0);
    }

    // Ventana de filtros de criaturas.
    openFilterPopup() {

        this.hideHoverCard?.();
        this.popup?.destroy();

        const filters = this.filters;
        const popup = this.add.container(0, 0).setDepth(1000);
        this.popup = popup;

        const close = () => {
            popup.destroy();

            if (this.popup === popup) {
                this.popup = null;
            }

            this.buildFilters();
            this.renderCatalog();
        };

        const reopen = () => this.openFilterPopup();

        // ---- Medidas ----
        const perRow = 6;
        const chipWidth = 132;
        const chipHeight = 30;
        const gap = 8;
        const left = 800 - (perRow * (chipWidth + gap) - gap) / 2;
        const titleHeight = 26;

        const sections = [
            { title: "TIPO", field: "type", options: CREATURE_TYPES },
            { title: "FAMILIA", field: "family", options: this.uniqueValues("family") },
            { title: "HÁBITAT", field: "habitat", options: this.uniqueValues("habitat") }
        ];

        const rowsOf = (count) => Math.ceil((count + 1) / perRow);   // +1 por "Todos"

        let height = 70 + 80;                                          // encabezado + botones
        sections.forEach(s => height += titleHeight + rowsOf(s.options.length) * (chipHeight + gap) + 10);
        height += titleHeight + 40 + gap + 10;                         // producción

        const top = 450 - height / 2;

        // ---- Fondo ----
        const backdrop = this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.6).setInteractive();
        backdrop.on("pointerdown", () => this.time.delayedCall(0, close));

        popup.add([
            backdrop,
            this.add.rectangle(800, 450, 900, height, 0x171923, 0.98)
                .setStrokeStyle(2, 0x78839c)
                .setInteractive()      // evita que el clic llegue al fondo y cierre la ventana
        ]);

        const matches = this.creatures.filter(card => this.passesFilters(card)).length;

        popup.add([
            this.add.text(800, top + 24, "FILTRAR CRIATURAS", {
                fontSize: "22px", color: "#ffffff", fontStyle: "bold"
            }).setOrigin(0.5),
            this.add.text(800, top + 50, `${matches} criatura${matches === 1 ? "" : "s"} coinciden`, {
                fontSize: "14px", color: "#94a3b8"
            }).setOrigin(0.5)
        ]);

        const chip = (x, y, width, height, label, active, onClick) => {

            const rect = this.add.rectangle(x, y, width, height, active ? 0x4a5368 : 0x252a38)
                .setStrokeStyle(active ? 2 : 1, active ? 0x7CFC90 : 0x3a4152)
                .setInteractive({ useHandCursor: true });

            const text = this.add.text(x, y, label, {
                fontSize: "12px",
                color: active ? "#ffffff" : "#94a3b8",
                fontStyle: "bold",
                align: "center",
                wordWrap: { width: width - 10 }
            }).setOrigin(0.5);

            rect.on("pointerdown", (pointer) => {
                if (!pointer.rightButtonDown()) {
                    this.time.delayedCall(0, onClick);
                }
            });

            popup.add([rect, text]);

            return rect;
        };

        // ---- Tipo, Familia, Hábitat (una opción cada uno; clic de nuevo la quita) ----
        let y = top + 76;

        sections.forEach(({ title, field, options }) => {

            popup.add(this.add.text(left, y, title, {
                fontSize: "13px", color: "#facc15", fontStyle: "bold"
            }));

            y += titleHeight;

            [[null, "Todos"], ...options.map(option => [option, option])].forEach(([value, label], i) => {

                const column = i % perRow;
                const row = Math.floor(i / perRow);

                chip(
                    left + chipWidth / 2 + column * (chipWidth + gap),
                    y + chipHeight / 2 + row * (chipHeight + gap),
                    chipWidth, chipHeight, label,
                    filters[field] === value,
                    () => {
                        filters[field] = filters[field] === value ? null : value;
                        reopen();
                    }
                );
            });

            y += rowsOf(options.length) * (chipHeight + gap) + 10;
        });

        // ---- Producción (varios recursos a la vez) ----
        popup.add(this.add.text(left, y, "PRODUCE (todos los marcados)", {
            fontSize: "13px", color: "#facc15", fontStyle: "bold"
        }));

        y += titleHeight;

        const resourceWidth = 96;
        const resourceLeft = 800 - (RESOURCE_ICONS.length * (resourceWidth + gap) - gap) / 2;

        RESOURCE_ICONS.forEach((key, index) => {

            const x = resourceLeft + resourceWidth / 2 + index * (resourceWidth + gap);
            const active = filters.resources.includes(index);

            chip(x, y + 20, resourceWidth, 40, "", active, () => {

                filters.resources = active
                    ? filters.resources.filter(i => i !== index)
                    : [...filters.resources, index];

                reopen();
            });

            popup.add(
                this.add.image(x, y + 20, key)
                    .setDisplaySize(28, 28)
                    .setAlpha(active ? 1 : 0.55)
            );
        });

        // ---- Botones ----
        const buttonsY = top + height - 40;

        this.button(popup, 690, buttonsY, 200, 44, "LIMPIAR", () => {
            filters.type = null;
            filters.family = null;
            filters.habitat = null;
            filters.resources = [];
            reopen();
        });

        this.button(popup, 910, buttonsY, 200, 44, "LISTO", close);
    }

    getTotals() {

        const sum = counts => Object.values(counts).reduce((total, n) => total + n, 0);

        const creatures = sum(this.draft.creatures);
        const utilities = sum(this.draft.utilities);

        return { creatures, utilities, total: creatures + utilities };
    }

    // Criaturas del mazo de cierta Rareza (sumando copias).
    countByRarity(rarity) {

        return Object.entries(this.draft.creatures).reduce((total, [name, count]) => {
            const card = this.allCreatures.find(creature => creature.name === name);
            return card?.rarity === rarity ? total + count : total;
        }, 0);
    }

    // Dibuja las cartas del catálogo según los filtros (se llama solo al cambiarlos).
    renderCatalog() {
        this.hideHoverCard("catalog");

        const scroll = this.catalogScroll;
        const { filters } = this;

        scroll.content.removeAll(true);
        this.cells = [];

        const isCreatures = filters.tab === "creatures";
        const kind = isCreatures ? "creatures" : "utilities";

        const items = (isCreatures ? this.creatures : this.utilities)
            .filter(card => this.passesFilters(card))
            .sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, "es"));

        const { x: viewX, y: viewY, width } = scroll.viewport;
        const columns = 8;
        const cellWidth = 126;
        const cellHeight = 164;
        const startX = viewX + (width - columns * cellWidth) / 2 + cellWidth / 2;
        const startY = viewY + cellHeight / 2 + 2;

        if (items.length === 0) {
            scroll.content.add(this.add.text(viewX + width / 2, viewY + 60, "No hay cartas con esos filtros.", {
                fontSize: "20px",
                color: "#94a3b8"
            }).setOrigin(0.5));
        }

        items.forEach((item, index) => {

            const x = startX + (index % columns) * cellWidth;
            const y = startY + Math.floor(index / columns) * cellHeight;

            const card = (isCreatures
                ? this.drawCreatureCard(item, 0, 0)
                : this.drawUtilityCard(item, 0, 0)
            ).setScale(0.5).setPosition(x, y);

            card.setSize(215, 300);
            card.setInteractive({ useHandCursor: true });

            card.on("pointerdown", (pointer) => {

                // La máscara oculta las cartas fuera de la zona, pero siguen recibiendo clics.
                if (!scroll.viewport.contains(pointer.x, pointer.y)) {
                    return;
                }

                if (pointer.rightButtonDown()) {
                    this.hideHoverCard();
                    this.showCardPreview(item, "creature");
                    return;
                }

                this.addCard(kind, item);
            });

            // Al pasar el cursor: la carta se ve más grande, centrada sobre su lugar.
            card.on("pointerover", (pointer) => {

                if (!scroll.viewport.contains(pointer.x, pointer.y)) {
                    return;
                }

                this.showHoverCard(item, x, y + scroll.content.y, "catalog", card);
            });

            card.on("pointerout", () => this.hideHoverCard("catalog", card));

            // Copias que lleva el mazo.
            const badgeBackground = this.add.rectangle(x + 36, y + 62, 40, 22, 0x171923)
                .setStrokeStyle(1, 0xffffff);

            const badgeText = this.add.text(x + 36, y + 62, "", {
                fontSize: "14px",
                color: "#ffffff",
                fontStyle: "bold"
            }).setOrigin(0.5);

            scroll.content.add([card, badgeBackground, badgeText]);

            this.cells.push({ kind, item, badgeBackground, badgeText });
        });

        scroll.setContentHeight(Math.ceil(items.length / columns) * cellHeight + 4);
        scroll.reset();

        this.refreshCounts();
    }

    // Actualiza solo los contadores "xN" del catálogo (sin redibujar las cartas).
    refreshCounts() {

        for (const cell of this.cells ?? []) {

            const count = this.draft[cell.kind][cell.item.name] ?? 0;
            const atLimit = count >= this.copyLimit(cell.kind, cell.item);

            cell.badgeBackground.setVisible(count > 0);

            cell.badgeText
                .setVisible(count > 0)
                .setText(`x${count}`)
                .setColor(atLimit ? "#7CFC90" : "#ffffff");
        }
    }

    addCard(kind, item) {

        const counts = this.draft[kind];
        const current = counts[item.name] ?? 0;
        const limit = this.copyLimit(kind, item);
        const totals = this.getTotals();

        if (current >= limit) {
            this.flash(`Máximo ${limit} copia${limit === 1 ? "" : "s"} de ${item.name}.`, "#ff7777");
            return;
        }

        if (kind === "creatures") {

            const rarityLimit = DECK_RULES.maxByRarity[item.rarity];

            if (rarityLimit !== undefined && this.countByRarity(item.rarity) >= rarityLimit) {
                this.flash(`Máximo ${rarityLimit} criaturas ${RARITY_NAMES[item.rarity]} por mazo.`, "#ff7777");
                return;
            }
        }

        if (kind === "utilities" && totals.utilities >= DECK_RULES.maxUtilities) {
            this.flash(`Máximo ${DECK_RULES.maxUtilities} utilidades por mazo.`, "#ff7777");
            return;
        }

        if (totals.total >= DECK_RULES.maxCards) {
            this.flash(`El mazo ya tiene ${DECK_RULES.maxCards} cartas.`, "#ff7777");
            return;
        }

        counts[item.name] = current + 1;
        this.changed();
    }

    removeCard(kind, name) {

        const counts = this.draft[kind];

        if (!counts[name]) {
            return;
        }

        counts[name]--;

        if (counts[name] <= 0) {
            delete counts[name];
        }

        this.changed();
    }

    changed() {
        this.dirty = true;
        this.refreshEditor();
    }

    // Encabezado, contadores del catálogo, lista y estado.
    refreshEditor() {

        const totals = this.getTotals();

        this.nameText.setText(`${this.draft.name}${this.dirty ? " *" : ""}  ✎`);

        // [reverso] actual / máximo, con la cantidad en rojo o verde según el mínimo.
        const enough = totals.total >= DECK_RULES.minCards && totals.total <= DECK_RULES.maxCards;

        this.countCurrent.setText(String(totals.total)).setColor(enough ? "#7CFC90" : "#ff7777");
        this.countMax.setText(` / ${DECK_RULES.maxCards}`);
        this.countExtra.setText(`Criaturas ${totals.creatures}  ·  Utilidades ${totals.utilities}/${DECK_RULES.maxUtilities}`);

        // Se centra todo el conjunto en x = 700.
        const iconWidth = 20;
        const gap = 8;
        const spacing = 28;

        const width = iconWidth + gap + this.countCurrent.width + this.countMax.width + spacing + this.countExtra.width;

        let x = 700 - width / 2;

        this.countIcon.setX(x + iconWidth / 2);
        x += iconWidth + gap;

        this.countCurrent.setX(x);
        x += this.countCurrent.width;

        this.countMax.setX(x);
        x += this.countMax.width + spacing;

        this.countExtra.setX(x);

        this.refreshCounts();
        this.renderDeckList();
        this.renderStatus();
    }

    // Lista del mazo: criaturas y utilidades por Rareza, con su cantidad.
    renderDeckList() {

        const scroll = this.listScroll;
        const { x, y: top, width } = scroll.viewport;

        scroll.content.removeAll(true);
        this.hideHoverCard("list");

        const entriesOf = (kind) => {

            const pool = kind === "creatures" ? this.allCreatures : this.allUtilities;

            return Object.entries(this.draft[kind])
                .map(([name, count]) => {
                    const item = pool.find(card => card.name === name);
                    return { kind, name, count, item, rarity: item?.rarity ?? -1 };
                })
                .sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, "es"));
        };

        const sections = [
            ["CRIATURAS", entriesOf("creatures")],
            ["UTILIDADES", entriesOf("utilities")]
        ].filter(([, entries]) => entries.length > 0);

        if (sections.length === 0) {

            scroll.content.add(this.add.text(x + width / 2, top + 40, "Aún no hay cartas.\nHaz clic en una carta del catálogo\npara añadirla.", {
                fontSize: "16px",
                color: "#94a3b8",
                align: "center"
            }).setOrigin(0.5, 0));

            scroll.setContentHeight(0);
            return;
        }

        const rowHeight = 28;
        let y = top;

        for (const [title, entries] of sections) {

            const total = entries.reduce((sum, entry) => sum + entry.count, 0);

            scroll.content.add(this.add.text(x + 4, y + rowHeight / 2, `${title} (${total})`, {
                fontSize: "13px",
                color: "#facc15",
                fontStyle: "bold"
            }).setOrigin(0, 0.5));

            y += rowHeight;

            for (const entry of entries) {

                const centerY = y + rowHeight / 2;

                const background = this.add.rectangle(x + width / 2, centerY, width, rowHeight - 2, 0xffffff, 0.001)
                    .setInteractive({ useHandCursor: true });

                const stripe = this.add.rectangle(x + 3, centerY, 5, rowHeight - 8, RARITY_COLORS[entry.rarity] ?? 0xff5555);

                const name = this.add.text(x + 16, centerY, entry.name, {
                    fontSize: "15px",
                    color: entry.item ? "#ffffff" : "#ff7777"
                }).setOrigin(0, 0.5);

                this.fitText(name, width - 70);

                const count = this.add.text(x + width - 6, centerY, `x${entry.count}`, {
                    fontSize: "15px",
                    color: "#cbd5e1",
                    fontStyle: "bold"
                }).setOrigin(1, 0.5);

                background.on("pointerover", (pointer) => {

                    background.setFillStyle(0xffffff, 0.12);

                    // La carta aparece a la izquierda de la lista, a la altura de la fila.
                    if (entry.item && scroll.viewport.contains(pointer.x, pointer.y)) {
                        this.showHoverCard(entry.item, 955, centerY + scroll.content.y, "list", background);
                    }
                });

                background.on("pointerout", () => {
                    background.setFillStyle(0xffffff, 0.001);
                    this.hideHoverCard("list", background);
                });

                background.on("pointerdown", (pointer) => {

                    if (!scroll.viewport.contains(pointer.x, pointer.y)) {
                        return;
                    }

                    if (pointer.rightButtonDown()) {

                        this.hideHoverCard();

                        if (entry.item) {
                            this.showCardPreview(entry.item, "creature");
                        }

                        return;
                    }

                    // La fila se destruye al redibujar la lista.
                    this.time.delayedCall(0, () => this.removeCard(entry.kind, entry.name));
                });

                scroll.content.add([background, stripe, name, count]);

                y += rowHeight;
            }
        }

        scroll.setContentHeight(y - top);
    }

    // ¿Es válido? Si no, los primeros problemas.
    renderStatus() {

        const layer = this.statusLayer;
        layer.removeAll(true);

        const { valid, cardErrors, missingResources } =
            validateDeck(this.draft, this.allCreatures, this.allUtilities);

        layer.add(this.add.text(1095, 640, valid ? "✔ MAZO VÁLIDO" : "✖ MAZO NO VÁLIDO", {
            fontSize: "16px",
            color: valid ? "#7CFC90" : "#ff7777",
            fontStyle: "bold"
        }));

        layer.add(this.add.text(1095, 672, "PRODUCCIÓN DEL MAZO", {
            fontSize: "12px",
            color: "#94a3b8",
            fontStyle: "bold"
        }));

        // Los ocho recursos; junto a los que ninguna criatura produce, un recuadro con "!".
        // Cartas del mazo (con copias) que producen cada recurso.
        const producers = RESOURCE_ICONS.map(() => 0);

        for (const [name, copies] of Object.entries(this.draft.creatures)) {

            const creature = this.allCreatures.find(card => card.name === name);

            creature?.production?.forEach((amount, index) => {
                if (Number(amount) > 0) {
                    producers[index] += copies;
                }
            });
        }

        // Los ocho recursos: con producción, la cantidad de cartas que lo producen;
        // sin ella, un recuadro con "!".
        RESOURCE_ICONS.forEach((key, index) => {

            const missing = missingResources.includes(index);
            const x = 1095 + index * 56;
            const y = 704;

            layer.add(
                this.add.image(x + 14, y, key)
                    .setDisplaySize(28, 28)
                    .setAlpha(missing ? 0.35 : 1)
            );

            if (!missing) {

                layer.add(this.add.text(x + 34, y, `${producers[index]}`, {
                    fontSize: "16px",
                    color: "#ffffff",
                    fontStyle: "bold"
                }).setOrigin(0, 0.5));

                return;
            }

            const box = this.add.rectangle(x + 40, y, 20, 20, 0x3a1d1d)
                .setStrokeStyle(2, 0xff5555)
                .setInteractive({ useHandCursor: true });

            const mark = this.add.text(x + 40, y, "!", {
                fontSize: "16px",
                color: "#ff5555",
                fontStyle: "bold"
            }).setOrigin(0.5);

            // Al hacer clic se explica qué falta.
            box.on("pointerdown", () => {
                this.flash(`Ninguna criatura del mazo produce ${key}.`, "#ff7777");
            });

            layer.add([box, mark]);
        });

        // Criaturas por Rareza: llevadas / máximo (verde = lleno, rojo = te pasaste).
        layer.add(this.add.text(1095, 728, "CRIATURAS POR RAREZA", {
            fontSize: "12px",
            color: "#94a3b8",
            fontStyle: "bold"
        }));

        RARITY_COLORS.forEach((color, rarity) => {

            const count = this.countByRarity(rarity);
            const limit = DECK_RULES.maxByRarity[rarity];
            const x = 1095 + rarity * 90;

            layer.add([
                this.add.rectangle(x + 7, 752, 14, 14, color),
                this.add.text(x + 20, 752, `${count}/${limit}`, {
                    fontSize: "14px",
                    color: count > limit ? "#ff7777" : count === limit ? "#7CFC90" : "#ffffff",
                    fontStyle: "bold"
                }).setOrigin(0, 0.5)
            ]);
        });

        // Problemas de cartas concretas (copias de más, cartas prohibidas...).
        if (cardErrors.length === 0) {
            return;
        }

        const shown = cardErrors.slice(0, 4);

        if (cardErrors.length > shown.length) {
            shown.push(`... y ${cardErrors.length - shown.length} más.`);
        }

        layer.add(this.add.text(1095, 774, shown.join("\n"), {
            fontSize: "13px",
            color: "#fca5a5",
            lineSpacing: 4,
            wordWrap: { width: 470 }
        }));
    }

    renameDeck() {

        const value = window.prompt("Nombre del mazo:", this.draft.name);

        if (value === null) {
            return;
        }

        const name = value.trim().slice(0, DECK_RULES.maxNameLength);

        if (!name) {
            this.flash("El mazo necesita un nombre.", "#ff7777");
            return;
        }

        this.draft.name = name;
        this.changed();
    }

    saveDraft() {

        const result = saveDeck(this.draft);

        if (!result.success) {
            this.flash(result.message, "#ff7777");
            return false;
        }

        this.draft.id = result.deck.id;
        this.dirty = false;

        const { valid } = validateDeck(this.draft, this.allCreatures, this.allUtilities);

        this.flash(
            valid ? "Mazo guardado." : "Mazo guardado (aún no es válido para jugar).",
            valid ? "#7CFC90" : "#facc15"
        );

        this.refreshEditor();
        return true;
    }

    leaveEditor() {

        if (!this.dirty) {
            this.showDeckList();
            return;
        }

        this.confirm("Hay cambios sin guardar.\n¿Salir sin guardarlos?", "SALIR", () => this.showDeckList());
    }

    // Respaldo de la máscara: franjas del color del fondo por encima y por debajo
    // de la zona visible. Se agregan DESPUÉS del contenido y ANTES de lo que debe
    // quedar encima (botones, filtros, títulos).
    addCovers(parent, area, viewport, color) {

        parent.add([
            this.add.rectangle(area.x, area.y, area.width, viewport.y - area.y, color)
                .setOrigin(0, 0),
            this.add.rectangle(
                area.x, viewport.bottom,
                area.width, area.y + area.height - viewport.bottom,
                color
            ).setOrigin(0, 0)
        ]);
    }
}

// Las funciones que dibujan cartas se toman prestadas de GameScene.
for (const method of CARD_DRAWING_METHODS) {
    DeckBuilderScene.prototype[method] = GameScene.prototype[method];
}