import { UTILITY_EFFECTS } from "./utilityAbilities.js";
import { boostCreature, grantResources, BASIC_RESOURCES, changeCounterWithReactions, hasAbilityTemplate, isStatusBlocked } from "../abilities.js";
import { removeStatus, applyStatus } from "../statusEffects.js";

const BOARD_ZONES = ["battlefield", "productionZone"];
const STATUSES = ["burn", "poison", "bleed", "stun", "freeze"];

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

                if (
                    creature && Number(creature.health) > 0 &&
                    matchesFilter(creature, params.filter) &&
                    (!params.hasTemplate || hasAbilityTemplate(creature, params.hasTemplate))
                ) {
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

// Utilidades que piden elegir una criatura del tablero.
const TARGETED_TEMPLATES = new Set(["counterOnTarget", "statusOnTarget"]);

export const utilityNeedsTarget = card =>
    (UTILITY_EFFECTS[card?.id] ?? []).some(effect => TARGETED_TEMPLATES.has(effect.template));

const HAND_LIMIT = 9;   // el mismo tope de drawCard()

// Motivo por el que una utilidad no se puede jugar ahora (null = sí se puede).
export function utilityBlocked(card, player) {

    for (const effect of UTILITY_EFFECTS[card?.id] ?? []) {

        if (effect.template === "searchDeck") {

            if (player.hand.length >= HAND_LIMIT) {
                return "Tu mano está llena.";
            }

            if (player.deck.length === 0) {
                return "Tu mazo está vacío.";
            }
        }

        if (effect.template === "recoverGraveyard" && player.graveyard.length === 0) {
            return "Tu Cementerio está vacío.";
        }
    }

    return null;
}

// Plantillas de efectos. Cada una recibe { gameState, owner, card } y sus params,
// y devuelve eventos para la interfaz.
const UTILITY_TEMPLATES = {

    // +X Salud (permanente, como otras mejoras de la carta).
    gainHealth({ gameState, owner }, params) {

        const events = [];

        for (const target of selectTargets(gameState, owner, params)) {

            const changes = boostCreature(target.creature, { health: params.amount });

            if (Object.keys(changes).length > 0) {
                events.push(statsEvent(target, changes));
            }
        }

        return events;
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
        const refresh = new Set();

        for (const target of selectTargets(gameState, owner, params)) {
            for (const status of STATUSES) {

                const event = removeStatus(target.creature, status, target.owner);

                if (event) {
                    events.push({ ...event, action: "cure", trigger: "utility" });

                    if (status === "bleed") {
                        refresh.add(target.owner);
                    }
                }
            }
        }

        // Sin Sangrado, las auras de Salud pendientes se aplican.
        for (const player of refresh) {
            events.push(...refreshAuras(player));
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

    // ID 14: suma un contador a la criatura que eligió el jugador (tools.target).
    counterOnTarget({ gameState, target }, params) {

        if (!target || Number(target.health) <= 0) {
            return [];
        }

        const targetOwner = gameState.players.find(player =>
            player.battlefield.includes(target) || player.productionZone.includes(target)
        );

        if (!targetOwner) {
            return [];
        }

        return changeCounterWithReactions(
            targetOwner, target, params.counter, params.amount, target, "utility"
        ) ?? [];
    },

    // ID 17: las criaturas que cumplan "filter" caen al Cementerio (de cada jugador por
    // separado) y las aliadas que cumplan "boost.filter" ganan stats por cada una que cayó.
    purgeAndBoost({ gameState }, params) {

        const events = [];

        for (const player of gameState.players) {

            const fallen = selectTargets(gameState, player, { side: "allies", filter: params.filter });

            if (fallen.length === 0) {
                continue;
            }

            for (const target of fallen) {

                const lost = Number(target.creature.health);

                // forcedOut: removeDefeatedCreatures la retira sin dejarla evitar la caída.
                target.creature.health = 0;
                target.creature.forcedOut = true;

                events.push(statsEvent(target, { health: -lost }));
            }

            const stats = {};

            for (const stat of ["attack", "health"]) {

                const perCard = params.boost.stats?.[stat] ?? 0;

                if (perCard) {
                    stats[stat] = perCard * fallen.length;
                }
            }

            for (const ally of selectTargets(gameState, player, { side: "allies", filter: params.boost.filter })) {

                const changes = boostCreature(ally.creature, stats);

                if (Object.keys(changes).length > 0) {
                    events.push(statsEvent(ally, changes));
                }
            }
        }

        return events;
    },

    // ID 18: la mano vuelve al Mazo, se baraja y se roban cartas (solo quien la activó).
    redrawHand({ owner, redrawHand }, params) {

        if (redrawHand) {
            redrawHand(params.count ?? 5);
        }

        return [];
    },

    // ID 22: mejora permanente a las criaturas que cumplan el filtro (por Salud/Ataque).
    // params: { stats: { attack?, health? }, side?, zone?, filter?, hasTemplate? }
    gainStats({ gameState, owner }, params) {

        const events = [];

        for (const target of selectTargets(gameState, owner, params)) {

            const changes = boostCreature(target.creature, params.stats ?? {});

            if (Object.keys(changes).length > 0) {
                events.push(statsEvent(target, changes));
            }
        }

        return events;
    },

    // ID 21: deja pendiente buscar cartas en el Mazo (la elección es la acción "search").
    searchDeck({ owner }, params) {

        owner.pendingSearch = { count: params.count ?? 2 };

        return [];
    },

    // ID 24: aplica un estado a la criatura que eligió el jugador (tools.target).
    statusOnTarget({ gameState, target }, params) {

        if (!target || Number(target.health) <= 0) {
            return [];
        }

        const targetOwner = gameState.players.find(player =>
            player.battlefield.includes(target) || player.productionZone.includes(target)
        );

        if (!targetOwner) {
            return [];
        }

        const event = applyStatus(target, params.status, params.amount ?? 1, {
            owner: targetOwner,
            immune: isStatusBlocked(targetOwner, target, params.status)
        });

        return event ? [{ ...event, trigger: "utility" }] : [];
    },

    // ID 25: deja pendiente rescatar cartas del Cementerio (la elección es la acción "recover").
    recoverGraveyard({ owner }, params) {

        owner.pendingRecover = { count: params.count ?? 3 };

        return [];
    },

    // ID 26: invoca una copia de cada carta de Producción en el espacio libre de su carril.
    summonProductionCopies({ owner, summonCreature }) {

        if (!summonCreature) {
            return [];
        }

        const events = [];

        owner.productionZone.forEach((card, slot) => {

            if (!card || Number(card.health) <= 0 || owner.battlefield[slot]) {
                return;
            }

            events.push(
                ...summonCreature(card.name, slot).map(event =>
                    event.type === "summon" ? { ...event, trigger: "utility" } : event
                )
            );
        });

        return events;
    },

    // ID 27 y 30: suma un contador a las criaturas que cumplan side / zone / filter.
    // params: { counter, amount, side?, zone?, filter? }
    gainCounter({ gameState, owner }, params) {

        const events = [];

        for (const target of selectTargets(gameState, owner, params)) {
            events.push(
                ...(changeCounterWithReactions(
                    target.owner, target.creature, params.counter, params.amount, target.creature, "utility"
                ) ?? [])
            );
        }

        return events;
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