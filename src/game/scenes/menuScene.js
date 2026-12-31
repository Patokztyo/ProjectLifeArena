import Phaser from "phaser";

export const gameVersion = "V 0.6";

// Todas las notas de parche de la carpeta, de la versión más nueva a la más vieja.
const changelogFiles = import.meta.glob("../changelogs/*.txt", {
    query: "?raw",
    import: "default",
    eager: true
});

const CHANGELOGS = Object.entries(changelogFiles)
    .map(([path, text]) => ({
        version: path.split("/").pop().replace(/\.txt$/, ""),
        text
    }))
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));

export class MenuScene extends Phaser.Scene {

    constructor() {
        super("MenuScene");
    }

    create() {

        this.cameras.main.setBackgroundColor("#171923");

        this.add.text(800, 260, "PROJECT LIFE ARENA", {
            fontSize: "56px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        this.createButton(800, 450, "LOCAL", () => {
            this.scene.start("NameScene");
        });

        this.createButton(800, 550, "ONLINE", () => {
            this.scene.start("OnlineScene");
        });

        this.createButton(800, 650, "GESTIONAR MAZOS", () => {
            this.scene.start("DeckBuilderScene");
        });

        this.add.text(60, 880, gameVersion, {
            fontSize: "24px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        this.createCornerButton(1460, 865, "NOTAS DE PARCHE", () => this.showChangelogPopup());
    }

    createButton(x, y, label, onClick, enabled = true) {

        const button = this.add.rectangle(
            x, y,
            420, 70,
            enabled ? 0x343b4c : 0x252a38
        ).setInteractive({ useHandCursor: true });

        this.add.text(x, y, label, {
            fontSize: "24px",
            color: enabled ? "#ffffff" : "#78839c",
            fontStyle: "bold"
        }).setOrigin(0.5);

        if (enabled) {
            button.on("pointerover", () => button.setFillStyle(0x4a5368));
            button.on("pointerout", () => button.setFillStyle(0x343b4c));
        }

        button.on("pointerdown", onClick);
    }

    showMessage(text) {

        this.message?.destroy();

        this.message = this.add.text(800, 660, text, {
            fontSize: "16px",
            color: "#facc15",
            backgroundColor: "#171923",
            padding: { x: 10, y: 6 }
        }).setOrigin(0.5);

        this.tweens.add({
            targets: this.message,
            alpha: 0,
            delay: 1500,
            duration: 500,
            onComplete: () => this.message?.destroy()
        });
    }

    // Botón pequeño para las esquinas.
    createCornerButton(x, y, label, onClick) {

        const button = this.add.rectangle(x, y, 260, 50, 0x343b4c)
            // .setStrokeStyle(2, 0x78839c)
            .setInteractive({ useHandCursor: true });

        this.add.text(x, y, label, {
            fontSize: "18px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        button.on("pointerover", () => button.setFillStyle(0x4a5368));
        button.on("pointerout", () => button.setFillStyle(0x343b4c));
        button.on("pointerdown", onClick);
    }

    // Ventana con el texto de las notas de parche (rueda del mouse o barra lateral).
    showChangelogPopup(version = CHANGELOGS[0]?.version) {

        if (this.changelogPopup?.active) {
            return;
        }

        const entry = CHANGELOGS.find(item => item.version === version);

        if (!entry) {
            this.showMessage("No hay notas de parche.");
            return;
        }

        const popup = this.add.container(0, 0).setDepth(100);
        this.changelogPopup = popup;

        // Capa oscura que bloquea los botones del menú.
        popup.add(this.add.rectangle(800, 450, 1600, 900, 0x000000, 0.75).setInteractive());

        const boxX = 800;
        const boxY = 450;
        const boxWidth = 1150;
        const boxHeight = 904;
        const boxColor = 0x171923;

        popup.add(
            this.add.rectangle(boxX, boxY, boxWidth, boxHeight, boxColor, 1)
                // .setStrokeStyle(2, 0x78839c)
        );

        // Área visible del texto (deja espacio a la derecha para la barra).
        const viewX = boxX - boxWidth / 2 + 40;
        const viewY = boxY - boxHeight / 2 + 130;
        const viewWidth = boxWidth - 100;
        const viewHeight = boxHeight - 230;

        // El texto vive en un contenedor; el contenedor es el que se mueve y se recorta.
        const content = this.add.container(0, 0);
        popup.add(content);

        const text = this.add.text(viewX, viewY, entry.text, {
            fontSize: "18px",
            color: "#e2e8f0",
            wordWrap: { width: viewWidth },
            lineSpacing: 6
        });

        content.add(text);

        const maskShape = this.make.graphics();
        maskShape.fillStyle(0xffffff);
        maskShape.fillRect(viewX, viewY, viewWidth, viewHeight);
        content.setMask(maskShape.createGeometryMask());

        // Respaldo: franjas del color del fondo arriba y abajo del área visible.
        const boxTop = boxY - boxHeight / 2 + 2;
        const boxBottom = boxY + boxHeight / 2 - 2;
        const viewBottom = viewY + viewHeight;

        popup.add([
            this.add.rectangle(boxX, (boxTop + viewY) / 2, boxWidth - 4, viewY - boxTop, boxColor, 1),
            this.add.rectangle(boxX, (viewBottom + boxBottom) / 2, boxWidth - 4, boxBottom - viewBottom, boxColor, 1)
        ]);

        // El título va por encima de la franja superior.
        popup.add(this.add.text(boxX, boxY - boxHeight / 2 + 38, `NOTAS DE PARCHE — V ${entry.version}`, {
            fontSize: "28px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5));

        const maxScroll = Math.max(0, text.height - viewHeight);
        let scrollY = 0;

        // ---------------- Barra de desplazamiento ----------------
        const scrollbarX = boxX + boxWidth / 2 - 30;
        const scrollbarWidth = 12;

        popup.add(
            this.add.rectangle(scrollbarX, viewY + viewHeight / 2, scrollbarWidth, viewHeight, 0x252a38)
                // .setStrokeStyle(1, 0x78839c)
        );

        const thumbHeight = text.height > 0
            ? Math.min(viewHeight, Math.max(40, viewHeight * (viewHeight / text.height)))
            : viewHeight;

        const thumbTravel = viewHeight - thumbHeight;

        const thumb = this.add.rectangle(
            scrollbarX, viewY + thumbHeight / 2,
            scrollbarWidth, thumbHeight,
            0x78839c
        ).setInteractive({ useHandCursor: true });

        popup.add(thumb);

        const updateScroll = (newScrollY) => {

            scrollY = Phaser.Math.Clamp(newScrollY, 0, maxScroll);
            content.y = -scrollY;

            const ratio = maxScroll > 0 ? scrollY / maxScroll : 0;
            thumb.y = viewY + thumbHeight / 2 + ratio * thumbTravel;
        };

        // Arrastre del pulgar.
        let dragging = false;
        let dragOffsetY = 0;

        thumb.on("pointerdown", (pointer) => {
            dragging = true;
            dragOffsetY = pointer.y - thumb.y;
        });

        const onPointerMove = (pointer) => {

            if (!dragging) {
                return;
            }

            const minY = viewY + thumbHeight / 2;
            const maxY = viewY + viewHeight - thumbHeight / 2;
            const newY = Phaser.Math.Clamp(pointer.y - dragOffsetY, minY, maxY);

            const ratio = thumbTravel > 0 ? (newY - minY) / thumbTravel : 0;

            updateScroll(ratio * maxScroll);
        };

        const stopDrag = () => {
            dragging = false;
        };

        const onWheel = (pointer, over, deltaX, deltaY) => {
            updateScroll(scrollY + deltaY);
        };

        this.input.on("pointermove", onPointerMove);
        this.input.on("pointerup", stopDrag);
        this.input.on("pointerupoutside", stopDrag);
        this.input.on("wheel", onWheel);

        // ---------------- Cerrar ----------------
        const closeY = boxY + boxHeight / 2 - 45;

        const closeButton = this.add.rectangle(boxX, closeY, 200, 50, 0x343b4c)
            // .setStrokeStyle(2, 0x78839c)
            .setInteractive({ useHandCursor: true });

        const closeText = this.add.text(boxX, closeY, "CERRAR", {
            fontSize: "20px",
            color: "#ffffff",
            fontStyle: "bold"
        }).setOrigin(0.5);

        closeButton.on("pointerover", () => closeButton.setFillStyle(0x4a5368));
        closeButton.on("pointerout", () => closeButton.setFillStyle(0x343b4c));

        const close = () => {
            this.input.off("pointermove", onPointerMove);
            this.input.off("pointerup", stopDrag);
            this.input.off("pointerupoutside", stopDrag);
            this.input.off("wheel", onWheel);

            maskShape.destroy();
            popup.destroy();
            this.changelogPopup = null;
        };

        closeButton.on("pointerdown", close);

        // ---------------- Selector de versión ----------------
        const chipWidth = 90;
        const chipGap = 10;
        const chipsY = boxY - boxHeight / 2 + 88;
        const chipsLeft = boxX - (CHANGELOGS.length * (chipWidth + chipGap) - chipGap) / 2;

        CHANGELOGS.forEach((item, index) => {

            const active = item.version === entry.version;
            const x = chipsLeft + chipWidth / 2 + index * (chipWidth + chipGap);

            const chip = this.add.rectangle(x, chipsY, chipWidth, 32, active ? 0x4a5368 : 0x252a38)
                .setStrokeStyle(active ? 2 : 1, active ? 0x7CFC90 : 0x3a4152)
                .setInteractive({ useHandCursor: true });

            const label = this.add.text(x, chipsY, `V ${item.version}`, {
                fontSize: "15px",
                color: active ? "#ffffff" : "#94a3b8",
                fontStyle: "bold"
            }).setOrigin(0.5);

            chip.on("pointerdown", () => {

                if (active) {
                    return;
                }

                // Se cierra y se vuelve a abrir con el archivo elegido.
                this.time.delayedCall(0, () => {
                    close();
                    this.showChangelogPopup(item.version);
                });
            });

            popup.add([chip, label]);
        });

        popup.add([closeButton, closeText]);
    }
}