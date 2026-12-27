import Papa from "papaparse";
import { setUtilities } from "./baseUtilities.js";

const UTILITY_TYPES = ["Terreno", "Evento", "Consumible"];

export async function loadUtilities() {

    const response = await fetch(
        `${import.meta.env.BASE_URL}utilities/utilitiesData.csv`
    );

    if (!response.ok) {
        throw new Error("No se pudo cargar utilitiesData.csv");
    }

    const csvText = await response.text();

    const result = Papa.parse(csvText, {
        header: true,
        delimiter: ",",   // el Efecto lleva comas: no dejar que se adivine
        skipEmptyLines: true,
        dynamicTyping: false,

        // Eliminar espacios innecesarios de encabezados y valores.
        transformHeader: header => header.trim().replace(/^\uFEFF/, ""),
        transform: value => value.trim()
    });

    if (result.errors.length > 0) {
        throw new Error(
            `Error al leer utilitiesData.csv: ${result.errors[0].message}`
        );
    }

    const requiredColumns = [
        "Nombre", "Rareza", "Tipo", "Duración", "Costo", "Efecto", "ID"
    ];

    const availableColumns = result.meta.fields || [];

    const missingColumns = requiredColumns.filter(
        column => !availableColumns.includes(column)
    );

    if (missingColumns.length > 0) {
        throw new Error(
            `Faltan columnas en utilitiesData.csv: ${missingColumns.join(", ")}`
        );
    }

    const seenIds = new Set();

    return result.data.map((row, index) => {

        // +2: la fila 1 es el encabezado.
        const where = `utilitiesData.csv, fila ${index + 2}`;

        const name = row["Nombre"];

        if (!name) {
            throw new Error(`${where}: falta el Nombre.`);
        }

        const type = row["Tipo"];

        if (!UTILITY_TYPES.includes(type)) {
            throw new Error(`${where} (${name}): Tipo "${type}" no válido. Usa ${UTILITY_TYPES.join(", ")}.`);
        }

        const rarity = Number(row["Rareza"]);

        if (!Number.isInteger(rarity) || rarity < 0 || rarity > 4) {
            throw new Error(`${where} (${name}): la Rareza debe ser un entero de 0 a 4.`);
        }

        // Vacía = no dura (Evento, Consumible). Solo los Terrenos la necesitan.
        const duration = row["Duración"] === "" ? null : Number(row["Duración"]);

        if (duration !== null && !(duration > 0)) {
            throw new Error(`${where} (${name}): la Duración debe ser un número mayor que 0 o estar vacía.`);
        }

        if (type === "Terreno" && duration === null) {
            throw new Error(`${where} (${name}): un Terreno necesita Duración.`);
        }

        const cost = Number(row["Costo"]);

        if (row["Costo"] === "" || !Number.isInteger(cost) || cost < 0) {
            throw new Error(`${where} (${name}): el Costo debe ser un entero de 0 o más.`);
        }

        const id = Number(row["ID"]);

        if (!Number.isInteger(id)) {
            throw new Error(`${where} (${name}): el ID debe ser un entero.`);
        }

        if (seenIds.has(id)) {
            throw new Error(`${where} (${name}): el ID ${id} está repetido.`);
        }

        seenIds.add(id);

        return setUtilities(name, rarity, type, duration, cost, row["Efecto"] || "", id);
    });
}