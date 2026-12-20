import { createToolInstance } from "./createToolInstance.js";

const TOOLBELT_CAPACITY = 3;

export function addToolToBelt(player, craftingItem) {
    if (player.toolbelt.length >= TOOLBELT_CAPACITY) {
        return {
            success: false,
            // message: "El cinturón de herramientas está lleno."
        };
    }

    const toolInstance = createToolInstance(craftingItem);
    player.toolbelt.push(toolInstance);

    return {
        success: true,
        // message: `${craftingItem.name} agregado al cinturón.`
    };
}

export function replaceToolInBelt(player, slotIndex, craftingItem) {
    if (slotIndex < 0 || slotIndex >= player.toolbelt.length) {
        return {
            success: false,
            // message: "El espacio seleccionado no es válido."
        };
    }

    const toolInstance = createToolInstance(craftingItem);
    player.toolbelt[slotIndex] = toolInstance;

    return {
        success: true,
        // message: `Herramienta reemplazada por ${craftingItem.name}.`
    };
}