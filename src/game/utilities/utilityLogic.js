import { UTILITY_EFFECTS } from "./utilityAbilities.js";
import { boostCreature, grantResources, BASIC_RESOURCES } from "../abilities.js";
import { removeStatus } from "../statusEffects.js";

const BOARD_ZONES = ["battlefield", "productionZone"];
const STATUSES = ["burn", "poison", "stun", "freeze"];

// Texto sin acentos ni mayúsculas, para comparar con el CSV.
const normalize = text => String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

// ¿La criatura cumple el filtro? { family, type, habitat, diet, rarity }
function matchesFilter(creature, filter = {}) {

    return Object.entries(filter).every(([key, value]) =>
        typeof value === "number"
            ? Number(creature[key]) === value
            : normalize(creature[key]) === normalize(value)
    );
}

// Criaturas afectadas según side / zone / filter. Devuelve [{ creature, owner }].
function selectTargets(gameState, owner, params) {

    const side = params.side ?? "all";
    const zones = (params.zone ?? "board") === "board" ? BOARD_ZONES : [params.zone];

    const players = gameState.players.filter(player =>
        side === "all" || (side === "allies" ? player === owner : player !== owner)
    );

    const targets = [];

    for (const player of players) {
        for (const zone of zones) {
            for (const creature of player[zone]) {

                if (creature && Number(creature.health) > 0 && matchesFilter(creature, params.filter)) {
                    targets.push({ creature, owner: player });
                }
            }
        }
    }

    return targets;
}

const statsEvent = (target, changes) => ({
    type: "stats",
    trigger: "utility",
    playerId: target.owner.id,
    creature: target.creature,
    changes
});

// Plantillas de efectos. Cada una recibe { gameState, owner, card } y sus params,
// y devuelve eventos para la interfaz.
const UTILITY_TEMPLATES = {

    // +X Salud (permanente, como otras mejoras de la carta).
    gainHealth({ gameState, owner }, params) {

        return selectTargets(gameState, owner, params).map(target => {

            const changes = boostCreature(target.creature, { health: params.amount });

            return statsEvent(target, changes);
        });
    },

    // -X Salud. Si llega a 0, la resuelve quien la llama (removeDefeatedCreatures).
    loseHealth({ gameState, owner }, params) {

        return selectTargets(gameState, owner, params).map(target => {

            target.creature.health = Number(target.creature.health) - params.amount;

            return statsEvent(target, { health: -params.amount });
        });
    },

    // Pierde un % de su Salud actual (por defecto, redondeado hacia abajo).
    loseHealthPercent({ gameState, owner }, params) {

        const round = Math[params.round ?? "floor"] ?? Math.floor;
        const events = [];

        for (const target of selectTargets(gameState, owner, params)) {

            const lost = round(Number(target.creature.health) * params.percent / 100);

            if (!(lost > 0)) {
                continue;
            }

            target.creature.health = Number(target.creature.health) - lost;
            events.push(statsEvent(target, { health: -lost }));
        }

        return events;
    },

    // +X de cada recurso básico (respeta los límites).
    grantAllResources({ owner }, params) {

        const gains = grantResources(
            owner,
            BASIC_RESOURCES.map(resource => ({ resource, amount: params.amount }))
        );

        if (gains.length === 0) {
            return [];
        }

        return [{ type: "resources", trigger: "utility", playerId: owner.id, gains }];
    },

    // Quita todos los Problemas de Estado.
    cureStatuses({ gameState, owner }, params) {

        const events = [];

        for (const target of selectTargets(gameState, owner, params)) {
            for (const status of STATUSES) {

                const event = removeStatus(target.creature, status, target.owner);

                if (event) {
                    events.push({ ...event, action: "cure", trigger: "utility" });
                }
            }
        }

        return events;
    },

    // Crea un Terreno "fantasma" (ID 2). La colocación la hace setupGame.js (summonTerrain).
    summonGhostTerrain({ summonTerrain }, params) {

        if (!summonTerrain) {
            return [];
        }

        // Todo se etiqueta "utility" para que se anime junto al resto del efecto.
        return summonTerrain(params.terrain).map(event => ({ ...event, trigger: "utility" }));
    },
};

// Ejecuta los efectos de una utilidad. Devuelve los eventos (no retira criaturas caídas).
export function runUtilityEffects(gameState, owner, card, tools = {}) {

    const events = [];

    for (const effect of UTILITY_EFFECTS[card.id] ?? []) {

        const template = UTILITY_TEMPLATES[effect.template];

        if (!template) {
            console.warn(`Plantilla de utilidad desconocida: ${effect.template}`);
            continue;
        }

        events.push(...template({ gameState, owner, card, ...tools }, effect.params ?? {}));
    }

    return events;
}