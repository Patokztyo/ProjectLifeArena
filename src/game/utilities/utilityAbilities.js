// Efectos de las cartas de utilidad, por ID del CSV (columna ID).
// Cada efecto: { template, params }. Parámetros de selección comunes:
//   side:   "all" (por defecto) | "allies" | "enemies"
//   zone:   "board" (por defecto) | "battlefield" | "productionZone"
//   filter: { family?, type?, habitat?, diet?, rarity? }  (texto sin importar acentos/mayúsculas)
export const UTILITY_EFFECTS = {
    2: [
        { template: "loseHealthPercent", params: { percent: 50, round: "floor", filter: { family: "Dinosaurio" } } },
        { template: "summonGhostTerrain", params: { terrain: "Cráter de Chicxulub" } }
    ],
    3: [{ template: "grantAllResources", params: { amount: 8 } }],
    5: [{ template: "loseHealth", params: { amount: 3, filter: { type: "Terrestre" } } }],
    8: [{ template: "gainHealth", params: { amount: 3, filter: { type: "Aéreo" } } }],
    12: [{ template: "gainHealth", params: { amount: 1, side: "allies", zone: "battlefield" } }],
    13: [{ template: "gainHealth", params: { amount: 3, side: "allies", zone: "battlefield" } }],
    14: [{ template: "counterOnTarget", params: { counter: "adrenaline", amount: 8 } }],
    15: [{ template: "cureStatuses", params: { side: "allies" } }],
    17: [{ template: "purgeAndBoost", params: {
            filter: { family: "Sinápsido" },
            boost: { filter: { family: "Dinosaurio" }, stats: { attack: 1, health: 1 } }
    } }],
    18: [{ template: "redrawHand", params: { count: 5 } }],

    21: [{ template: "searchDeck", params: { count: 2 } }],
    22: [{ template: "gainStats", params: {
            side: "allies", hasTemplate: "copyBoostOnEnter", stats: { attack: 3, health: 2 }
    } }],
    24: [{ template: "statusOnTarget", params: { status: "stun" } }],
    25: [{ template: "recoverGraveyard", params: { count: 3 } }],
    26: [{ template: "summonProductionCopies", params: {} }],
    27: [{ template: "gainCounter", params: { counter: "adrenaline", amount: 3, side: "allies" } }],
    30: [{ template: "gainCounter", params: { counter: "armor", amount: 3, filter: { family: "Invertebrado" } } }],
    //Aumentar salud en base a familia
    //{ template: "gainHealth", params: { amount: 3, filter: { family: "Mamífero" } } }
};

export const TERRAIN_EFFECTS = {
    0: [
        { template: "healthOnCombatStart", params: { amount: 1,  condition: "isInvertebrate" } },
        { template: "healthOnCombatStart", params: { amount: -1, condition: "!isInvertebrate" } }
    ],
    1: [{ template: "boostEveryCombat", params: { attack: 1, health: 1, condition: "isCommon" } }],
    4: [{ template: "boostEveryCombat", params: { attack: 1, health: 2, condition: "isFish" } }],
    6: [
        { template: "healthOnCombatStart", params: { amount: 3, condition: "isDinosaur" } },
        { template: "healthOnCombatStart", params: { amount: 3, condition: "isReptile" } },
        { template: "healthOnCombatStart", params: { amount: 3, condition: "isSynapsid" } }
    ],
    7: [{ template: "resourceProductionBonus", params: { resource: "egg", amount: 1 } }],
    9: [{ template: "counterOnCombatStart", params: { counter: "adrenaline", amount: 1 } }],
    10: [
        { template: "creatureStatusImmunity", params: { condition: "isFish" } },
        { template: "creatureStatusImmunity", params: { condition: "isInvertebrate" } }
    ],
    11: [
        { template: "boostEveryCombat", params: { health: 2, counters: { adrenaline: 3 }, condition: "isAmphibian" } },
        { template: "boostEveryCombat", params: { health: 2, counters: { adrenaline: 3 }, condition: "isInvertebrate" } }
    ],
    16: [
        { template: "healthOnCombatStart", params: { amount: -3, condition: "isDinosaur" } },
        { template: "boostEveryCombat", params: { attack: 3, condition: "isMammal" } }
    ],
    19: [
        { template: "boostEveryCombat", params: { attack: 2, health: 2, condition: "isDinosaur" } },
        { template: "boostEveryCombat", params: { attack: 2, health: 2, condition: "isBird" } }
    ],
    20: [
        { template: "damageTakenFlat", params: { amount: 1, condition: "isAerial" } },
        { template: "damageTakenFlat", params: { amount: 1, condition: "isInvertebrate" } }
    ],
    23: [
        { template: "creatureStatusImmunity", params: { condition: "isDinosaur" } },
        { template: "creatureStatusImmunity", params: { condition: "isReptile" } }
    ],
    28: [
        { template: "boostEveryCombat", params: { attack: 2, counters: { armor: 1 }, condition: "isReptile" } },
        { template: "boostEveryCombat", params: { attack: 2, counters: { armor: 1 }, condition: "isSynapsid" } }
    ],
    29: [{ template: "boostEveryCombat", params: { attack: 2, counters: { adrenaline: 3 }, condition: "isMammal" } }],

    //Ejemplo de como sería un terreno de aura en vez de permanente
    // 1: [{ template: "conditionalAura", params: { attack: 1, health: 1, condition: "isCommon" } }],
};