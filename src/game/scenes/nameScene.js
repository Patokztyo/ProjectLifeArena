import Phaser from "phaser";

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

        this.createButton(800, 650, "COMENZAR", true, () => this.startGame());
        this.createButton(800, 725, "VOLVER", false, () => this.scene.start("MenuScene"));

        this.add.text(60, 880, "V 0.4", {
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

        this.scene.start("GameScene", { playerNames });
    }
}