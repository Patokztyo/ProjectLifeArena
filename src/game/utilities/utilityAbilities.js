// Efectos de las cartas de utilidad, por ID del CSV (columna ID).
// Cada efecto: { template, params }. Parámetros de selección comunes:
//   side:   "all" (por defecto) | "allies" | "enemies"
//   zone:   "board" (por defecto) | "battlefield" | "productionZone"
//   filter: { family?, type?, habitat?, diet?, rarity? }  (texto sin importar acentos/mayúsculas)
export const UTILITY_EFFECTS = {
    2: [
        { template: "loseHealthPercent", params: { percent: 50, round: "floor", filter: { family: "Dinosaurio" } } },
        { template: "gainHealth", params: { amount: 3, filter: { family: "Mamífero" } } }
    ],
    3: [{ template: "grantAllResources", params: { amount: 2 } }],
    5: [{ template: "loseHealth", params: { amount: 3, filter: { type: "Terrestre" } } }],
    12: [{ template: "gainHealth", params: { amount: 1, side: "allies", zone: "battlefield" } }],
    13: [{ template: "gainHealth", params: { amount: 3, side: "allies", zone: "battlefield" } }],
    15: [{ template: "cureStatuses", params: { side: "allies" } }]
};