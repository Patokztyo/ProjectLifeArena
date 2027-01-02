// Capa de acciones: TODO lo que un jugador puede hacer en su turno.
// Cada acción es un objeto sencillo (se puede enviar por la red) y
// applyAction la ejecuta con la lógica de siempre (setupGame.js).
//
// Las criaturas no viajan por la red: se indican por posición (zona + espacio
// o índice), porque los dos jugadores tienen un estado idéntico.

import {
    startTaming, continueTaming, placeTamedCreature, placeFirstCreature, placeTerrain,
    craftPlayerItem, sacrificeAlly, moveCreature, endPlayerTurn, useActiveAbility, activateUtility,
    useGrinder, resolveDevour, resolveSearch, resolveRecover, surrender, sacrificeToGrinder
} from "./setupGame.js";
import { resolveHealthTransforms } from "./abilities.js";

// Dónde está una criatura del tablero: { zone, slot } (o null).
export function locateCreature(player, creature) {

    for (const zone of ["battlefield", "productionZone"]) {

        const slot = player[zone].indexOf(creature);

        if (slot !== -1) {
            return { zone, slot };
        }
    }

    return null;
}

// Ejecuta una acción sobre el estado. Devuelve:
//   ok:     true si la acción se aplicó (y por tanto debe enviarse al rival)
//   result: lo que devuelve la función original (para la interfaz)
export function applyAction(gameState, action) {

    const player = gameState.currentPlayer;
    let result;

    switch (action?.type) {

        case "startTaming":
            result = startTaming(gameState, action.handIndex);
            break;

        case "continueTaming":
            result = continueTaming(gameState, player.tamingTargets[action.tamingIndex]);
            break;

        case "placeTamed":
            result = placeTamedCreature(
                gameState, action.zone, action.slotIndex,
                player.tamingTargets[action.tamingIndex]
            );
            break;

        case "placeFirst":
            result = placeFirstCreature(gameState, action.handIndex, action.zone, action.slotIndex);
            break;

        case "craft":
            result = craftPlayerItem(gameState, action.itemName, action.slotIndex ?? null);
            break;

        case "sacrifice": {
            const carrier = player[action.carrier?.zone]?.[action.carrier?.slot];
            const target = player[action.target?.zone]?.[action.target?.slot];
            result = sacrificeAlly(gameState, carrier, target);
            break;
        }

        case "grindSacrifice":
            result = sacrificeToGrinder(gameState, action.target);
            break;

        case "move":
            result = moveCreature(gameState, action.from, action.to);
            break;

        case "activate": {
            const carrier = player[action.carrier?.zone]?.[action.carrier?.slot];
            result = useActiveAbility(gameState, carrier, action.target ?? null);
            break;
        }

        case "placeTerrain":
            result = placeTerrain(gameState, action.handIndex);
            break;

        case "activateUtility":
            result = activateUtility(gameState, action.handIndex, action.target ?? null);
            break;

        case "grind":
            result = useGrinder(gameState, action.resource);
            break;

        case "devour":
            result = resolveDevour(gameState, action.handIndex ?? null);
            break;

        case "search":
            result = resolveSearch(gameState, action.indexes ?? []);
            break;

        case "recover":
            result = resolveRecover(gameState, action.indexes ?? []);
            break;

        case "surrender":
            result = surrender(gameState);
            break;

        case "endTurn": {
            if (gameState.currentPlayer.pendingDevour) {
                return { ok: false, result: { success: false, message: "Primero decide si devoras una criatura." } };
            }
            if (gameState.currentPlayer.pendingSearch) {
                return { ok: false, result: { success: false, message: "Primero elige las cartas que buscas en tu Mazo." } };
            }
            if (gameState.currentPlayer.pendingRecover) {
                return { ok: false, result: { success: false, message: "Primero elige las cartas que rescatas del Cementerio." } };
            }
            result = endPlayerTurn(gameState);
            return { ok: true, result };
        }

        default:
            return { ok: false, result: { success: false, message: "Acción desconocida." } };
    }

    // ID 123 y 124: transformaciones por Salud tras cualquier acción.
    if (result?.success === true) {

        const healthEvents = resolveHealthTransforms(gameState);

        if (healthEvents.length > 0) {
            result.abilityEvents = [...(result.abilityEvents ?? []), ...healthEvents];
        }
    }

    return { ok: result?.success === true, result };
}

// Resumen de lo importante del estado. Los dos jugadores deben obtener
// exactamente el mismo; si no, la partida se desincronizó.
export function stateSummary(gameState) {

    const names = list => list.map(card => card?.name ?? null);
    const board = list => list.map(card => card ? [card.name, card.health, card.attack, card.counters?.adrenaline ?? 0, card.devoured?.name ?? null] : null);

    return {
        turn: gameState.turnNumber,
        round: gameState.roundNumber,
        current: gameState.currentPlayerIndex,
        over: gameState.gameOver,
        terrain: gameState.terrain
            ? [gameState.terrain.card.name, gameState.terrain.owner.id, gameState.terrain.card.actualDuration ?? null]
            : null,
        players: gameState.players.map(player => ({
            health: player.health,
            resources: player.resources,
            gasoline: player.gasoline ?? 0,
            hand: names(player.hand),
            deck: names(player.deck),
            graveyard: names(player.graveyard),
            battlefield: board(player.battlefield),
            productionZone: board(player.productionZone),
            toolbelt: player.toolbelt.map(item => [item.name, item.remainingDurability ?? null]),
            taming: names(player.tamingTargets ?? []),
            tamingSlot: player.tamingSlot?.name ?? null,
            moved: player.hasMovedCreature,
            activeUsed: player.activeUsed ?? {},
            grinderUsed: Boolean(player.grinderUsed),
            grinderSacrificeUsed: Boolean(player.grinderSacrificeUsed),
        }))
    };
}

// Huella corta del estado (FNV-1a).
export function stateChecksum(gameState) {

    const text = JSON.stringify(stateSummary(gameState));
    let hash = 0x811c9dc5;

    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return hash.toString(16);
}