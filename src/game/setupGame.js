import { createPlayer } from "./player";
import { generateDeck, shuffle } from "./generateDeck";
import { buildDeck } from "./decks";
import { loadCreatures } from "./creatures/loadCreatures";
import { loadCraftingData } from "./tools/loadCraftingData";
import { loadUtilities } from "./utilities/loadUtilities.js";
import { setupInitialToolbelt } from "./setupToolbelt";
import { addResource, hasEnoughResources, spendResources, GASOLINE_LIMIT } from "./resources";
import { craftItem } from "./crafting";
import { advanceTaming, clearTamingState } from "./taming";
import { applyForm } from "./creatures/baseCreature.js";
import {
    triggerAbilities, getAttackBonus, getHealthBonus, getProductionBonus,
    getDamageDealtPercent, getDamageTakenPercent, getAllyFlatReduction,
    refreshAuras, getTemporaryAttack, expireTemporaryBonuses, getReflectDamage,
    ignoresBattlefield, hasAbilityTemplate, blocksOverkill, getAbilityParams,
    triggerTerrain, getResourceProductionBonus, getGrantedProduction, canBeDevoured,
    boostCreature, ignoresDefenses, huntsCorners, getDamageTakenFlat, ignoresArmor,
    splitsDamage, healthBlocked, bleedHeals, linkPlayers, transformWithEvents, getAmmoCraftBonus,
    resolveHealthTransforms
} from "./abilities";
import { runUtilityEffects, utilityNeedsTarget, utilityBlocked } from "./utilities/utilityLogic.js";
import { isStunned, isFrozen, canAct, hasStatus, clearStatuses, advanceStatuses } from "./statusEffects";
import { random, setSeed } from "./random.js";
import { clearCounters, takeDeathCounters, getCounter, absorbWithArmor } from "./combatComplements.js";

const RESOURCE_ORDER = [
    "wood",
    "stone",
    "hide",
    "metal",
    "polymer",
    "berry",
    "meat",
    "egg"
];

const BATTLEFIELD_SLOTS = 3;
const PRODUCTION_ZONE_CAPACITY = 3;
const TAMING_CAPACITY = 2;

export async function gameStart({ seed = null, firstPlayerIndex: forcedFirst = null, decks = [] } = {}) {

    // Con la misma semilla, los dos jugadores obtienen la misma partida
    setSeed(seed ?? Math.floor(Math.random() * 2 ** 32));

    // 1. Crear jugadores
    const player1 = createPlayer(1);
    const player2 = createPlayer(2);

    const players = [player1, player2];

    linkPlayers(player1, player2);

    // 2. Cargar criaturas y objetos fabricables
    const creatures = await loadCreatures();
    const items = await loadCraftingData();
    const utilities = await loadUtilities();

    // 3. Generar los mazos (cada jugador usa el que eligió; por defecto, el procedural)
    players.forEach((player, index) => {
        player.deck = buildDeck(decks[index], creatures, utilities);

        // Guardar una copia del mazo original
        player.originalDeck = [...player.deck];
    });

    // 4. Asignar herramientas iniciales
    for (const player of players) {
        setupInitialToolbelt(player, items);
    }

    // 5. Robar la mano inicial (Con al menos 2 criatura comunes)
    for (const player of players) {
        drawOpeningHand(player);
    }

    // 6. Jugador inicial (en online lo decide el servidor)
    const firstPlayerIndex = forcedFirst ?? Math.floor(random() * players.length);

    const gameState = {
        players: players,
        creatures: creatures,
        items: items,
        utilities: utilities,

        terrain: null,

        // Jugador que inició originalmente la partida
        firstPlayerIndex: firstPlayerIndex,

        // Jugador que inicia la ronda actual
        roundFirstPlayerIndex: firstPlayerIndex,

        currentPlayerIndex: firstPlayerIndex,
        currentPlayer: players[firstPlayerIndex],

        turnNumber: 1,
        roundNumber: 0,
        gameOver: false,
        winner: null,
        reveal: null,
    };

    // El primer turno de la partida no roba carta
    startTurn(gameState.currentPlayer, false);

    return gameState;
}


export function startTurn(player, shouldDrawCard = true) {

    // La habilidad 12 se puede usar una vez por turno
    player.sacrificeUsed = false;
    player.grinderSacrificeUsed = false;
    player.hasMovedCreature = false;
    // Las habilidades activas 4 y 68 también se usan una vez por turno
    player.activeUsed = {};

    // Cartas robadas en este turno (para animarlas en la interfaz)
    const drawn = [];

    // Robar una carta, excepto cuando se indique lo contrario
    if (shouldDrawCard) {
        if (player.hand.length < 8) {
            const card = drawCard(player);

            if (card) {
                drawn.push(card);
            }
        }
    }

    // Robar una carta adicional por cada carta enviada al cementerio
    const extraDraws = player.extraDraws ?? 0;

    for (let i = 0; i < extraDraws; i++) {
        const card = drawCard(player);

        if (card) {
            drawn.push(card);
        }
    }

    player.extraDraws = 0;
    player.drawnThisTurn = drawn;

    // Registrar el turno del jugador
    player.turn++;
}


export function drawCard(player) {

    if (player.hand.length >= 9) {
        return null;
    }

    if (player.deck.length === 0) {
        return null;
    }

    const card = player.deck.shift();

    player.hand.push(card);

    return card;
}

const OPENING_HAND_SIZE = 5;
const OPENING_MIN_COMMONS = 2;

// Criatura común: rareza 0 y que no sea carta de utilidad.
const isCommonCreature = card => card.rarity === 0 && !card.isUtility;

// Robar la mano inicial. Debe incluir al menos OPENING_MIN_COMMONS criaturas comunes;
// si no, la mano vuelve al mazo, se baraja y se vuelve a robar.
function drawOpeningHand(player) {

    const MAX_ATTEMPTS = 100;

    // Si el mazo (por ser personalizado) tiene menos comunes de las pedidas,
    // se pide solo lo que existe para no repetir intentos inútiles.
    const commonsInDeck = player.deck.filter(isCommonCreature).length;
    const required = Math.min(OPENING_MIN_COMMONS, commonsInDeck);

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {

        for (let i = 0; i < OPENING_HAND_SIZE; i++) {
            drawCard(player);
        }

        if (player.hand.filter(isCommonCreature).length >= required) {
            return;
        }

        // Pocas comunes: devolver la mano al mazo y barajar
        player.deck.push(...player.hand);
        player.hand.length = 0;
        shuffle(player.deck);
    }

    // Respaldo (no debería ocurrir con un mazo normal)
    console.warn(`No se encontró una mano con ${required} cartas comunes para el Jugador ${player.id}.`);

    for (let i = 0; i < OPENING_HAND_SIZE; i++) {
        drawCard(player);
    }
}

// ignoreStun: para mostrar la carta (el aturdimiento solo evita que entregue recursos).
export function getCreatureProduction(creature, owner, { ignoreStun = false } = {}) {

    // Aturdida: no produce recursos.
    if (!ignoreStun && isStunned(creature)) {
        return RESOURCE_ORDER.map(() => 0);
    }

    const bonus = getProductionBonus(creature, { owner });

    return RESOURCE_ORDER.map((resource, index) => {
        const base = Number(creature.production?.[index] ?? 0);

        // Los bonos solo mejoran lo que la criatura ya produce...
        const improved = base > 0
            ? base + bonus + getResourceProductionBonus(creature, { owner, resource })
            : base;

        // ...salvo los recursos que una habilidad le otorga (ID 7) y el bono permanente (ID 120).
        return improved
            + getGrantedProduction(creature, { owner, resource })
            + Number(creature.productionBonus?.[index] ?? 0);
    });
}

// Recalcular la producción total del jugador
export function calculateProduction(player) {

    // Reiniciar la producción total.
    for (const resource of RESOURCE_ORDER) {
        player.production[resource] = 0;
    }

    const boardCreatures = [
    ...player.productionZone.filter(Boolean),
    ...player.battlefield.filter(Boolean)
];

    for (const creature of boardCreatures) {

        getCreatureProduction(creature, player).forEach((amount, index) => {

            if (Number.isFinite(amount)) {
                player.production[RESOURCE_ORDER[index]] += amount;
            }
        });
    }

    for (const item of player.toolbelt) {

        RESOURCE_ORDER.forEach(resource => {

            const amount = Number(
                item.production?.[resource] ?? 0
            );

            if (Number.isFinite(amount)) {
                player.production[resource] += amount;
            }
        });
    }

    return player.production;
}

// Una herramienta es de producción si genera al menos un recurso
function producesResources(item) {
    return Object.values(item.production ?? {}).some(
        amount => Number(amount) > 0
    );
}

// Entregar los recursos al comienzo del turno
export function turnProduction(player) {

    const abilityEvents = [];

    // Habilidades "antes de producir" (ID 120): cuentan en la producción de esta ronda.
    for (const creature of [...player.productionZone, ...player.battlefield].filter(Boolean)) {

        if (isStunned(creature)) {
            continue;
        }

        abilityEvents.push(...triggerAbilities(creature, "onProductionStart", { owner: player }));
    }

    // Actualizar la producción total
    calculateProduction(player);

    // Guardar las cantidades anteriores.
    const previousResources = { ...player.resources };

    // Añadir los recursos respetando sus límites
    for (const resource of RESOURCE_ORDER) {

        const amount = player.production[resource];

        if (amount > 0) {
            addResource(player, resource, amount);
        }
    }

    // Habilidades "al entregar la producción" (ID 3, 74): después de la producción base.
    for (const creature of [...player.productionZone, ...player.battlefield].filter(Boolean)) {

        if (isStunned(creature)) {
            continue;
        }

        abilityEvents.push(...triggerAbilities(creature, "onProduction", { owner: player }));
    }

    // Reducir la durabilidad de las herramientas de producción
    for (let i = player.toolbelt.length - 1; i >= 0; i--) {

        const item = player.toolbelt[i];

        if (!producesResources(item)) {
            continue;
        }

        if (item.remainingDurability == null) {
            continue;
        }

        item.remainingDurability--;

        if (item.remainingDurability <= 0) {
            player.toolbelt.splice(i, 1);
        }
    }

    // Identificar qué recursos cambiaron
    const updatedResources = {};

    for (const resource of Object.keys(player.resources)) {

        if (previousResources[resource] !== player.resources[resource]) {
            updatedResources[resource] = player.resources[resource];
        }
    }

    return {
        toolbelt: player.toolbelt,
        resources: player.resources,
        updatedResources,
        abilityEvents
    };
}



// Enviar una criatura al cementerio
export function creatureCardLost(player, zone, space) {

    if (zone !== "battlefield" && zone !== "productionZone") {
        return {
            success: false,
            message: "La zona indicada no es válida."
        };
    }

    const targetZone = player[zone];

    if (
        !Number.isInteger(space) ||
        space < 0 ||
        space >= targetZone.length ||
        !targetZone[space]
    ) {
        return {
            success: false,
            message: "El espacio seleccionado no es válido."
        };
    }

    //No se si sea correcto
    const lostCreature = targetZone[space];
    targetZone[space] = null;

    const abilityEvents = sendToGraveyard(player, lostCreature, null, space);

    return {
        success: true,
        creature: lostCreature,
        abilityEvents
    };
}

// Motivo por el que una criatura no puede usar la habilidad 12 ahora (null = sí puede).
export function checkSacrificeAlly(gameState, creature) {

    const player = gameState.currentPlayer;

    if (!hasAbilityTemplate(creature, "sacrificeAlly")) {
        return "Esta criatura no tiene una habilidad activa.";
    }

    const board = boardCreatures(player);

    if (!board.includes(creature) || Number(creature.health) <= 0) {
        return "Solo puedes usarla con una criatura de tu tablero.";
    }

    if (player.sacrificeUsed) {
        return "Ya enviaste una criatura al Cementerio este turno.";
    }

    if (!board.some(card => card !== creature)) {
        return "No tienes otra criatura en el tablero para enviar.";
    }

    return null;
}

// Habilidad 12: la portadora envía a un aliado al Cementerio y se mejora.
export function sacrificeAlly(gameState, carrier, target) {

    const player = gameState.currentPlayer;
    const blocked = checkSacrificeAlly(gameState, carrier);

    if (blocked) {
        return { success: false, message: blocked };
    }

    const zone = player.battlefield.includes(target)
        ? "battlefield"
        : player.productionZone.includes(target)
            ? "productionZone"
            : null;

    if (!zone || target === carrier) {
        return { success: false, message: "Elige a otro aliado de tu tablero." };
    }
    
    const slot = player[zone].indexOf(target);      // ANTES de vaciarlo
    player[zone][slot] = null;
    player.sacrificeUsed = true;

    const abilityEvents = [
        ...sendToGraveyard(player, target, gameState, slot),
        ...triggerAbilities(carrier, "onActivate", { owner: player, target })
    ];

    resolveSuccessions(gameState, abilityEvents);

    return {
        success: true,
        carrier,
        target,
        zone,
        abilityEvents,
        message: `${target.name} fue enviado al Cementerio.`
    };
}

// Habilidades activas SIN objetivo: se usan con un clic en la criatura (ID 4 y 68).
const ACTIVE_TEMPLATES = ["redrawHand", "peekDeck", "transformIntoBoard"];

// Criaturas del tablero (de ambos jugadores) a las que "carrier" puede transformarse (ID 115).
export function transformTargets(gameState, carrier) {

    return gameState.players
        .flatMap(boardCreatures)
        .filter(card =>
            card !== carrier &&
            Number(card.health) > 0 &&
            card.name !== carrier.name &&
            Number(card.rarity) <= Number(carrier.rarity) &&
            gameState.creatures.some(form => form.name === card.name)
        );
}

// Nombre de la plantilla activa (sin objetivo) de una criatura, o null.
export function activeTemplateOf(creature) {
    return ACTIVE_TEMPLATES.find(name => hasAbilityTemplate(creature, name)) ?? null;
}

// Motivo por el que no puede usarse ahora (null = sí puede).
export function checkActiveAbility(gameState, creature) {

    const player = gameState.currentPlayer;
    const template = creature ? activeTemplateOf(creature) : null;

    if (!template) {
        return "Esta criatura no tiene una habilidad activa.";
    }

    if (!boardCreatures(player).includes(creature) || Number(creature.health) <= 0) {
        return "Solo puedes usarla con una criatura de tu tablero.";
    }

    if (player.activeUsed?.[template]) {
        return "Ya usaste esta habilidad este turno.";
    }

    if (template === "peekDeck" && player.deck.length === 0) {
        return "Tu mazo está vacío.";
    }

    if (template === "redrawHand" && player.hand.length + player.deck.length === 0) {
        return "No tienes cartas en la mano ni en el mazo.";
    }

    if (template === "transformIntoBoard" && transformTargets(gameState, creature).length === 0) {
        return "No hay ninguna criatura a la que puedas transformarte.";
    }

    return null;
}

// La mano vuelve al Mazo, se baraja (con random(): igual en online) y se roban "count" cartas.
function redrawPlayerHand(player, count) {

    player.deck.push(...player.hand.splice(0));
    shuffle(player.deck);

    const drawn = [];

    for (let i = 0; i < count; i++) {

        const card = drawCard(player);

        if (card) {
            drawn.push(card);
        }
    }

    // La interfaz las anima como las cartas robadas al empezar el turno.
    player.drawnThisTurn = drawn;

    return drawn;
}

// Criatura del tablero señalada por una acción: { side: "own" | "enemy", zone, slot }.
function resolveBoardTarget(gameState, ref) {

    if (!ref || !["own", "enemy"].includes(ref.side) || !["battlefield", "productionZone"].includes(ref.zone)) {
        return null;
    }

    const player = ref.side === "own"
        ? gameState.currentPlayer
        : gameState.players.find(p => p !== gameState.currentPlayer);

    const creature = player?.[ref.zone]?.[ref.slot] ?? null;

    return creature && Number(creature.health) > 0 ? creature : null;
}

// Usa la habilidad activa de una criatura (ID 4: ver el Mazo / ID 68: renovar la mano).
// La mejora de estadísticas solo la recibe la criatura que la activó.
export function useActiveAbility(gameState, carrier, targetRef = null) {

    const player = gameState.currentPlayer;
    const blocked = checkActiveAbility(gameState, carrier);

    if (blocked) {
        return { success: false, message: blocked };
    }

    const template = activeTemplateOf(carrier);

    if (template === "transformIntoBoard") {

        const target = resolveBoardTarget(gameState, targetRef);

        if (!target || !transformTargets(gameState, carrier).includes(target)) {
            return { success: false, message: "Elige una criatura válida (Rareza igual o menor y otro nombre)." };
        }

        player.activeUsed ??= {};
        player.activeUsed[template] = true;

        const form = gameState.creatures.find(card => card.name === target.name);

        return {
            success: true,
            template,
            carrier,
            abilityEvents: transformWithEvents(gameState, carrier, form, "onActivate"),
            message: `${carrier.name} se transformó en ${form.name}.`
        };
    }

    // Una vez por turno, por jugador y por habilidad (se reinicia en startTurn).
    player.activeUsed ??= {};
    player.activeUsed[template] = true;

    const result = { success: true, template, carrier };

    if (template === "redrawHand") {
        const { count = 5 } = getAbilityParams(carrier, template);
        const drawn = redrawPlayerHand(player, count);

        result.drawn = drawn;
        result.message = `${carrier.name}: regresó tu mano al Mazo y robaste ${drawn.length} cartas.`;

    } else {
        result.peeked = player.deck[0];
        result.message = `${carrier.name}: la siguiente carta de tu Mazo es ${result.peeked.name}.`;
    }

    result.abilityEvents = triggerAbilities(carrier, "onActivate", { owner: player, drawn: result.drawn ?? [] });

    return result;
}

// Buscar un objetivo dando prioridad al slot opuesto.
// isAlive permite ignorar criaturas que ya cayeron en este combate.
function findTargetSlot(zone, preferredSlot, isAlive = () => true) {

    const priority = [preferredSlot, 0, 1, 2];
    const checkedSlots = new Set();

    for (const slot of priority) {

        if (checkedSlots.has(slot)) {
            continue;
        }

        checkedSlots.add(slot);

        if (zone[slot] && isAlive(zone[slot])) {
            return slot;
        }
    }

    return -1;
}

// Objetivo en una zona del rival (Campo de Batalla o Zona de Producción) para un atacante,
// con las esquinas eligiendo primero.
//   attackerSlot: espacio del atacante (0, 1 o 2); su rival "de frente" es 2 - attackerSlot.
//   picks: { all: espacios elegidos por esquinas, diverted: los que una esquina tomó sin tenerlo de frente }
//   cornerHunter (ID 108): esquina -> esquina contraria, de frente, centro; centro -> esquinas, centro.
// Devuelve el espacio del objetivo, o -1 si no hay ninguno.
function findBattlefieldTarget(zone, attackerSlot, isAlive, picks, cornerHunter = false) {

    const alive = slot => Boolean(zone[slot]) && isAlive(zone[slot]);
    const opposite = 2 - attackerSlot;

    if (cornerHunter) {

        const order = attackerSlot === 1 ? [0, 2, 1] : [attackerSlot, opposite, 1];
        const slot = order.find(alive);

        if (slot === undefined) {
            return -1;
        }

        if (attackerSlot !== 1) {

            picks.all.add(slot);

            if (slot !== opposite) {
                picks.diverted.add(slot);
            }
        }

        return slot;
    }

    // Esquinas: de frente -> centro (nunca la esquina lejana).
    if (attackerSlot !== 1) {

        for (const slot of [opposite, 1]) {

            if (!alive(slot)) {
                continue;
            }

            picks.all.add(slot);

            if (slot !== opposite) {
                picks.diverted.add(slot);
            }

            return slot;
        }

        return -1;
    }

    // Centro: de frente, salvo que una esquina se lo haya quitado.
    if (alive(1)) {

        if (picks.diverted.has(1)) {

            const side = [0, 2].find(slot => alive(slot) && !picks.all.has(slot));

            if (side !== undefined) {
                return side;
            }
        }

        return 1;
    }

    // Sin nadie de frente: cualquier lado vivo.
    return [0, 2].find(alive) ?? -1;
}

// Ataque real de una criatura: base + bonos de habilidades pasivas.
export function effectiveAttack(creature, owner) {
    const base = Number(creature.attack) || 0;
    return Math.max(0, base + getAttackBonus(creature, { owner }) + getTemporaryAttack(creature));
}

// Salud real de una criatura: lo que le queda + bonos de habilidades.
export function effectiveHealth(creature, owner) {
    return Number(creature.health) + getHealthBonus(creature, { owner });
}

// Daño final de UN golpe, con las habilidades de ambos lados.
// source/target pueden ser null (herramientas de respuesta, golpes al jugador).
function calculateHitDamage(baseDamage, source, sourceOwner, target, targetOwner, applyDealt = true) {

    // % extra que inflige el atacante.
    const dealt = source && applyDealt
        ? getDamageDealtPercent(source, { owner: sourceOwner, other: target })
        : 0;

    let damage = baseDamage;
    let taken = 0;

    // ID 106: el atacante ignora las reducciones de daño del objetivo.
    const piercing = Boolean(source) && ignoresDefenses(source, { owner: sourceOwner });

    if (target && !piercing) {

        // Reducción fija de las aliadas del objetivo (Mammoth).
        let flat = 0;

        for (const ally of targetOwner.battlefield) {
            if (ally) {
                flat += getAllyFlatReduction(ally, { owner: targetOwner });
            }
        }

        // Reducción fija propia del objetivo (Terreno ID 20).
        flat += getDamageTakenFlat(target, { owner: targetOwner, other: source });

        damage = Math.max(0, damage - flat);

        // % que reduce el propio objetivo.
        taken = getDamageTakenPercent(target, { owner: targetOwner, other: source });
    }

    damage = damage * (1 + dealt / 100) * (1 - Math.min(taken, 100) / 100);

    const final = Math.round(damage);

    // Un golpe real siempre hace al menos 1 de daño.
    if (baseDamage > 0) {
        return Math.max(1, final);
    }

    return Math.max(0, final);
}

// Buscar el golpe que derrotó a una criatura (el que cruza su salud a 0).
function findKillingHit(hits, victim, startHealth) {

    let remaining = startHealth;

    for (const hit of hits) {

        if (hit.victim !== victim) {
            continue;
        }

        remaining -= hit.damage;

        if (remaining <= 0) {
            return hit;
        }
    }

    return null;
}

// Desgastar las herramientas del Cinturón que aportan daño y no producen.
// Cada respuesta del jugador resta 1 de durabilidad a cada una.
function wearDamageTools(player, times, brokenTools) {

    for (let i = player.toolbelt.length - 1; i >= 0; i--) {

        const item = player.toolbelt[i];

        if ((Number(item.damage) || 0) <= 0) {
            continue;
        }

        // Las herramientas de producción se desgastan por ronda.
        if (producesResources(item)) {
            continue;
        }

        if (item.remainingDurability == null) {
            continue;
        }

        item.remainingDurability -= times;

        if (item.remainingDurability <= 0) {
            player.toolbelt.splice(i, 1);
            brokenTools.push({ playerId: player.id, item });
        }
    }
}

// Comprobar que el destino de una criatura esté disponible.
function validateDestination(player, zone, slotIndex) {

    if (zone === "battlefield") {

        if (
            !Number.isInteger(slotIndex) ||
            slotIndex < 0 ||
            slotIndex >= BATTLEFIELD_SLOTS
        ) {
            return { success: false, message: "El espacio seleccionado no es válido." };
        }

        if (player.battlefield[slotIndex]) {
            return { success: false, message: "Ese espacio ya está ocupado." };
        }

        return null;
    }

    if (zone === "productionZone") {

        if (
            !Number.isInteger(slotIndex) ||
            slotIndex < 0 ||
            slotIndex >= PRODUCTION_ZONE_CAPACITY
        ) {
            return { success: false, message: "El espacio seleccionado no es válido." };
        }

        if (player.productionZone[slotIndex]) {
            return { success: false, message: "Ese espacio ya está ocupado." };
        }

        return null;
    }

    return { success: false, message: "La zona indicada no es válida." };
}

// Colocar una criatura ya domesticada en su zona.
function placeCreature(gameState, player, creature, zone, slotIndex) {

    // Valores originales, para restaurarlos al ir al Cementerio.
    creature.baseAttack ??= Number(creature.attack);
    creature.baseHealth ??= Number(creature.health);

    enterZone(creature, zone);

    player[zone][slotIndex] = creature;   // "battlefield" o "productionZone"
    const placedSlot = slotIndex;

    // La criatura ya está en el tablero: ahora sí cuenta para las copias.
    const abilityEvents = [
        ...triggerAbilities(creature, "onEnterBoard", {
            owner: player,
            gameState,
            summonTerrain: name => summonTerrain(gameState, player, name, creature)
        }),
        ...refreshAuras(player)
    ];

    return { slot: placedSlot, abilityEvents };
}

// Registrar en qué zona está una criatura y reiniciar su contador de rondas.
function enterZone(creature, zone) {
    creature.boardZone = zone;
    creature.roundsInZone = 0;
}

// Paso 1: mover una criatura de la mano al Espacio de Domesticación
// e intentar dormirla y alimentarla.
export function startTaming(gameState, handIndex) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (
        !Number.isInteger(handIndex) ||
        handIndex < 0 ||
        handIndex >= player.hand.length
    ) {
        return { success: false, message: "La carta seleccionada no es válida." };
    }

    const freeSlot = player.tamingTargets.indexOf(null);

    if (freeSlot === -1) {
        return {
            success: false,
            message: `Ya estás domesticando a ${TAMING_CAPACITY} criaturas.`
        };
    }

    const creature = player.hand[handIndex];

    if (creature.isUtility) {
        return { success: false, message: "Esa carta de utilidad no se juega en esta zona." };
    }

    const result = advanceTaming(player, creature);

    // Sin herramienta válida: la carta se queda en la mano.
    if (!result.success) {
        return result;
    }

    player.hand.splice(handIndex, 1);
    player.tamingTargets[freeSlot] = creature;

    return result;
}

// Paso 2: continuar con una de las criaturas pendientes.
export function continueTaming(gameState, creature) {

    const player = gameState.currentPlayer;

    if (!creature || !player?.tamingTargets.includes(creature)) {
        return { success: false, message: "No hay ninguna criatura en domesticación." };
    }

    if (creature.isTamed) {
        return {
            success: false,
            message: `${creature.name} ya está domesticado. Colócalo en el Campo de Batalla o en la Zona de Producción.`
        };
    }

    const wasAsleep = creature.isAsleep === true;
    const result = advanceTaming(player, creature);

    if (!result.success) {
        return result;
    }

    // Ya estaba dormida y sigue sin comida: no avanzó nada.
    if (wasAsleep && result.stage === "hungry") {
        return {
            success: false,
            message: `${creature.name}: ${result.feeding.message}`
        };
    }

    return result;
}

// Paso 3: colocar una criatura ya domesticada en el tablero.
export function placeTamedCreature(gameState, zone, slotIndex = null, creature = null) {

    const player = gameState.currentPlayer;
    const tamingIndex = player?.tamingTargets.indexOf(creature) ?? -1;

    if (!creature || tamingIndex === -1) {
        return { success: false, message: "No hay ninguna criatura en domesticación." };
    }

    if (!creature.isTamed) {
        return {
            success: false,
            message: `${creature.name} aún no está domesticado.`
        };
    }

    const destinationError = validateDestination(player, zone, slotIndex);

    if (destinationError) {
        return destinationError;
    }

    player.tamingTargets[tamingIndex] = null;
    clearTamingState(creature);

    const { slot: placedSlot, abilityEvents } = placeCreature(gameState, player, creature, zone, slotIndex);

    player.hasPlacedCreature = true;

    return {
        success: true,
        placed: true,
        creature,
        zone,
        slotIndex: placedSlot,
        abilityEvents,
        message: `${creature.name} entró ${getZoneName(zone)}.`
    };
}

// Acción "devour": handIndex = carta de la mano, o null para omitir.
export function resolveDevour(gameState, handIndex = null) {

    const player = gameState.currentPlayer;
    const pending = player?.pendingDevour;

    if (!pending) {
        return { success: false, message: "No hay nada que devorar." };
    }

    const { carrier, stats } = pending;

    if (handIndex === null) {
        player.pendingDevour = null;
        return { success: true, skipped: true, abilityEvents: [] };
    }

    const card = Number.isInteger(handIndex) ? player.hand[handIndex] : null;

    if (!card || !canBeDevoured(card)) {
        return { success: false, message: "Esa carta no se puede devorar." };
    }

    if (!boardCreatures(player).includes(carrier) || Number(carrier.health) <= 0 || carrier.devoured) {
        player.pendingDevour = null;
        return { success: false, message: "La criatura ya no puede devorar." };
    }

    player.hand.splice(handIndex, 1);
    carrier.devoured = card;
    player.pendingDevour = null;

    const changes = {};

    for (const key of ["attack", "health"]) {
        const amount = Number(stats?.[key]) || 0;

        if (key === "health" && amount > 0 && healthBlocked(carrier)) {
            continue;   // Sangrado: no puede ganar Salud
        }

        if (amount) {
            carrier[key] = Number(carrier[key]) + amount;
            changes[key] = amount;
        }
    }

    const abilityEvents = [
        { type: "stats", trigger: "devour", playerId: player.id, creature: carrier, changes },
        ...refreshAuras(player)
    ];

    return { success: true, devoured: card, carrier, abilityEvents };
}

// Acción "search" (evento ID 21): indexes = posiciones del Mazo que se toman (hasta pending.count).
export function resolveSearch(gameState, indexes = []) {

    const player = gameState.currentPlayer;
    const pending = player?.pendingSearch;

    if (!pending) {
        return { success: false, message: "No hay nada que buscar." };
    }

    const unique = [...new Set(indexes)];

    const valid = unique.length === indexes.length &&
        unique.length <= pending.count &&
        unique.every(index => Number.isInteger(index) && index >= 0 && index < player.deck.length) &&
        player.hand.length + unique.length <= 9;

    if (!valid) {
        return { success: false, message: "Selección no válida." };
    }

    // En el orden en que se eligieron.
    const found = indexes.map(index => player.deck[index]);

    [...indexes].sort((a, b) => b - a).forEach(index => player.deck.splice(index, 1));

    player.hand.push(...found);
    shuffle(player.deck);   // con random(): igual en online

    player.pendingSearch = null;

    // La interfaz las anima como cartas robadas.
    player.drawnThisTurn = found;

    return { success: true, found, abilityEvents: [] };
}

// Acción "recover" (evento ID 25): indexes = posiciones del Cementerio que vuelven al Mazo.
export function resolveRecover(gameState, indexes = []) {

    const player = gameState.currentPlayer;
    const pending = player?.pendingRecover;

    if (!pending) {
        return { success: false, message: "No hay nada que rescatar." };
    }

    const unique = [...new Set(indexes)];

    const valid = unique.length === indexes.length &&
        unique.length <= pending.count &&
        unique.every(index => Number.isInteger(index) && index >= 0 && index < player.graveyard.length);

    if (!valid) {
        return { success: false, message: "Selección no válida." };
    }

    const recovered = indexes.map(index => player.graveyard[index]);

    [...indexes].sort((a, b) => b - a).forEach(index => player.graveyard.splice(index, 1));

    player.deck.push(...recovered);
    shuffle(player.deck);   // con random(): igual en online

    player.pendingRecover = null;

    return { success: true, recovered, abilityEvents: [] };
}

// Coloca a las cartas devoradas cuya devoradora cayó. Agrega los eventos a abilityEvents.
export function resolveSuccessions(gameState, abilityEvents = [], phase = "combat") {

    const successions = [];

    for (const player of gameState.players) {

        const queue = player.successions;

        if (!queue?.length) {
            continue;
        }

        player.successions = [];

        for (const entry of queue) {

            const creature = entry.card;
            const other = entry.zone === "battlefield" ? "productionZone" : "battlefield";
            let spot = null;

            for (const zone of [entry.zone, other]) {

                if (zone === entry.zone && entry.slot != null && entry.slot >= 0 && !player[zone][entry.slot]) {
                    spot = { zone, slot: entry.slot };
                    break;
                }

                const free = player[zone].findIndex(card => !card);

                if (free !== -1) {
                    spot = { zone, slot: free };
                    break;
                }
            }

            // Sin espacio libre: va directo al Cementerio.
            if (!spot) {
                player.graveyard.push(creature);
                continue;
            }

            const stats = { attack: Number(creature.attack), health: Number(creature.health) };
            const placed = placeCreature(gameState, player, creature, spot.zone, spot.slot);

            const event = {
                type: "succession",
                trigger: "succession",
                phase,
                playerId: player.id,
                creature,
                zone: spot.zone,
                slot: spot.slot,
                stats
            };

            const entryEvents = placed.abilityEvents.map(e => ({ ...e, trigger: "succession", cause: creature }));

            abilityEvents.push(event, ...entryEvents);
            successions.push(event);
        }
    }

    return successions;
}

function getZoneName(zone) {
    return zone === "battlefield"
        ? "al Campo de Batalla"
        : "a la Zona de Producción";
}

// Retira del tablero a las criaturas sin Salud (con las mismas reglas que el combate):
// pueden evitar caer, dejan sus habilidades "al retirarse" y suman al Cementerio.
function removeDefeatedCreatures(gameState, abilityEvents, cause = "utility") {

    const defeated = [];

    for (const player of gameState.players) {
        for (const zone of ["battlefield", "productionZone"]) {
            for (let slot = 0; slot < player[zone].length; slot++) {

                const creature = player[zone][slot];

                if (!creature || Number(creature.health) > 0) {
                    continue;
                }

                // ¿Evita caer? (no, si la enviaron directo al Cementerio: utilidad ID 17)
                const saved = creature.forcedOut
                    ? []
                    : triggerAbilities(creature, "onWouldDie", { gameState, owner: player });

                if (saved.length > 0) {
                    abilityEvents.push(...saved);
                    continue;
                }

                player[zone][slot] = null;
                abilityEvents.push(...sendToGraveyard(player, creature, gameState, slot));

                defeated.push({ playerId: player.id, creature, zone, slot, cause });
            }
        }
    }

    resolveSuccessions(gameState, abilityEvents, cause);

    return defeated;
}

// Activar un Consumible o un Evento desde la mano (gasta Combustible = costo).
// No ocupa espacio: hace su efecto y se va directo al Cementerio de quien la activó.
export function activateUtility(gameState, handIndex, targetRef = null) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (
        !Number.isInteger(handIndex) ||
        handIndex < 0 ||
        handIndex >= player.hand.length
    ) {
        return { success: false, message: "La carta seleccionada no es válida." };
    }

    const card = player.hand[handIndex];

    if (!card.isUtility || (card.type !== "Consumible" && card.type !== "Evento")) {
        return { success: false, message: "Solo los Consumibles y los Eventos se activan así." };
    }

    const cost = Number(card.cost) || 0;
    const gasoline = player.gasoline ?? 0;

    if (gasoline < cost) {
        return {
            success: false,
            message: `Necesitas ${cost} de Combustible para activar ${card.name} (tienes ${gasoline}).`
        };
    }

    const blocked = utilityBlocked(card, player);

    if (blocked) {
        return { success: false, message: blocked };
    }

    // Algunas utilidades piden elegir una criatura del tablero (ID 14).
    let target = null;

    if (utilityNeedsTarget(card)) {

        target = resolveBoardTarget(gameState, targetRef);

        if (!target) {
            return { success: false, message: "Elige una criatura del tablero." };
        }
    }

    player.gasoline = gasoline - cost;
    player.hand.splice(handIndex, 1);

    // Efecto, y después las criaturas que se quedaron sin Salud.
    let drawn = null;

    const abilityEvents = runUtilityEffects(gameState, player, card, {
        summonTerrain: name => summonTerrain(gameState, player, name),
        summonCreature: (name, slot) => summonCreature(gameState, player, name, slot),
        target,
        redrawHand: count => (drawn = redrawPlayerHand(player, count))
    });
    const defeatedCreatures = removeDefeatedCreatures(gameState, abilityEvents);

    card.actualDuration = card.duration;
    player.graveyard.push(card);

    return {
        success: true,
        activated: true,
        utility: card,
        drawn,
        abilityEvents,
        defeatedCreatures,
        message: `${card.name} se activó.`
    };
}

// Colocar una carta de Terreno en el espacio compartido (gasta Combustible = costo).
// Si ya había un Terreno, se reemplaza y va al Cementerio de quien lo colocó.
export function placeTerrain(gameState, handIndex) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (
        !Number.isInteger(handIndex) ||
        handIndex < 0 ||
        handIndex >= player.hand.length
    ) {
        return { success: false, message: "La carta seleccionada no es válida." };
    }

    const card = player.hand[handIndex];

    if (!card.isUtility || card.type !== "Terreno") {
        return { success: false, message: "Solo las cartas de Terreno se colocan en ese espacio." };
    }

    const cost = Number(card.cost) || 0;
    const gasoline = player.gasoline ?? 0;

    if (gasoline < cost) {
        return {
            success: false,
            message: `Necesitas ${cost} de Combustible para colocar ${card.name} (tienes ${gasoline}).`
        };
    }

    // Un Terreno activo solo se reemplaza por uno de MAYOR Rareza (igual Rareza no basta).
    const active = gameState.terrain ?? null;

    if (active && Number(card.rarity) <= Number(active.card.rarity)) {
        return {
            success: false,
            message: `${card.name} no puede reemplazar a ${active.card.name}: necesita ser de mayor Rareza.`
        };
    }

    player.gasoline = gasoline - cost;
    player.hand.splice(handIndex, 1);

    // El Terreno anterior (de quien sea) va al Cementerio de quien lo colocó.
    const previous = gameState.terrain ?? null;

    if (previous) {
        discardTerrain(previous);
    }

    card.actualDuration = card.duration;

    card.affected = new WeakSet();

    // Sus efectos continuos (auras, etc.) se aplican a todo el tablero.
    const abilityEvents = setTerrain(gameState, { card, owner: player });

    return {
        success: true,
        placed: true,
        utility: card,
        replaced: previous?.card ?? null,
        replacedOwner: previous?.owner ?? null,
        abilityEvents,
        message: previous
            ? `${card.name} reemplazó a ${previous.card.name}.`
            : `${card.name} entró al espacio de Terreno.`
    };
}

// Retira un Terreno del juego: va al Cementerio de quien lo colocó,
// salvo las cartas "fantasma" (creadas por una habilidad), que simplemente desaparecen.
function discardTerrain({ card, owner }) {

    card.actualDuration = card.duration;

    if (!card.ghost) {
        owner.graveyard.push(card);
    }
}

// Pone (o quita, con null) el Terreno activo y lo refleja en cada jugador (player.terrain),
// que es lo que consultan las habilidades. Recalcula las auras de todo el tablero.
function setTerrain(gameState, terrain) {

    gameState.terrain = terrain;

    for (const player of gameState.players) {
        player.terrain = terrain?.card ?? null;
    }

    const events = [];

    for (const player of gameState.players) {
        events.push(...refreshAuras(player));
    }

    // Habilidades que reaccionan a que el Terreno aparezca o desaparezca (ID 83 y 84).
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            events.push(...triggerAbilities(creature, "onTerrainChange", { gameState, owner: player }));
        }
    }

    return events;
}

// Coloca un Terreno por efecto de una habilidad (sin costo). Reemplaza al activo,
// que va al Cementerio de quien lo colocaba.
function summonTerrain(gameState, owner, name, creature) {

    const template = gameState.utilities.find(card => card.name === name && card.type === "Terreno");

    if (!template) {
        console.warn(`summonTerrain: no existe el Terreno "${name}" en el CSV.`);
        return [];
    }

    // Copia propia: no es la carta del mazo.
    const card = { ...template, actualDuration: template.duration, affected: new WeakSet(), ghost: true };

    const previous = gameState.terrain ?? null;

    if (previous) {
        discardTerrain(previous);
    }

    return [
        { type: "terrain", trigger: "onEnterBoard", playerId: owner.id, creature, card },
        ...setTerrain(gameState, { card, owner })
    ];
}

// Invoca una criatura "fantasma" en un espacio vacío del Campo de Batalla.
// No va al Cementerio al caer. Devuelve los eventos (el primero es el de la invocación).
function summonCreature(gameState, owner, name, slot, zone = "battlefield") {

    const template = gameState.creatures.find(card => card.name === name);

    if (!template || owner[zone][slot]) {
        return [];
    }

    // Copia propia: no es una carta del mazo.
    const creature = { ...template, production: [...(template.production ?? [])], ghost: true };

    creature.baseAttack = Number(creature.attack);
    creature.baseHealth = Number(creature.health);

    // enterZone(creature, "battlefield");
    // owner.battlefield[slot] = creature;

    enterZone(creature, zone);
    owner[zone][slot] = creature;

    // Estadísticas con las que aparece, para animarla.
    const stats = { attack: Number(creature.attack), health: Number(creature.health) };

    const entryEvents = [
        ...triggerAbilities(creature, "onEnterBoard", {
            owner,
            gameState,
            summonTerrain: terrainName => summonTerrain(gameState, owner, terrainName, creature)
        }),
        ...triggerAbilities(creature, "onSummoned", { owner, gameState }),
        ...refreshAuras(owner)
    ].map(event => ({ ...event, trigger: "summon", cause: creature }));

    // Habilidades de las aliadas que reaccionan a la invocación (ID 102).
    const allyEvents = boardCreatures(owner)
        .filter(card => card !== creature && Number(card.health) > 0)
        .flatMap(ally => triggerAbilities(ally, "onAllySummoned", { owner, gameState, summoned: creature }))
        .map(event => ({ ...event, trigger: "summon", cause: creature }));

    return [
        { type: "summon", playerId: owner.id, creature, zone, slot, stats },
        ...entryEvents,
        ...allyEvents
    ];
}

// Colocar la primera criatura del jugador sin domesticarla.
// Solo se permite con una criatura común.
export function placeFirstCreature(gameState, handIndex, zone, slotIndex = null) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (player.freeCommonUsed) {
        return {
            success: false,
            message: "Ya usaste tu criatura común gratis. Las demás deben pasar por el Espacio de Domesticación."
        };
    }

    if (
        !Number.isInteger(handIndex) ||
        handIndex < 0 ||
        handIndex >= player.hand.length
    ) {
        return { success: false, message: "La carta seleccionada no es válida." };
    }

    const creature = player.hand[handIndex];

    if (creature.isUtility) {
        return { success: false, message: "Esa carta de utilidad no se juega en esta zona." };
    }

    if (creature.rarity !== 0) {
        return {
            success: false,
            message: "Tu primera criatura debe ser común para colocarse sin domesticar. Las demás deben pasar por el Espacio de Domesticación."
        };
    }

    const destinationError = validateDestination(player, zone, slotIndex);

    if (destinationError) {
        return destinationError;
    }

    player.hand.splice(handIndex, 1);

    const { slot: placedSlot, abilityEvents } = placeCreature(gameState, player, creature, zone, slotIndex);

    player.hasPlacedCreature = true;
    player.freeCommonUsed = true;

    return {
        success: true,
        placed: true,
        creature,
        zone,
        slotIndex: placedSlot,
        abilityEvents,
        // message: `${creature.name} entró ${getZoneName(zone)} sin necesidad de domesticarse.`
    };
}

// Mover una criatura del tablero a otro espacio (Campo de Batalla o Zona de
// Producción). Si el espacio está ocupado, las dos cartas se intercambian.
// Una vez por turno.
export function moveCreature(gameState, from, to) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (player.hasMovedCreature) {
        return { success: false, message: "Ya moviste una criatura este turno." };
    }

    const isZone = zone => zone === "battlefield" || zone === "productionZone";
    const isSlot = slot => Number.isInteger(slot) && slot >= 0 && slot < 3;

    if (!from || !to || !isZone(from.zone) || !isZone(to.zone) || !isSlot(from.slot) || !isSlot(to.slot)) {
        return { success: false, message: "El espacio seleccionado no es válido." };
    }

    if (from.zone === to.zone && from.slot === to.slot) {
        return { success: false, message: "La criatura ya está en ese espacio." };
    }

    const creature = player[from.zone][from.slot];

    if (!creature) {
        return { success: false, message: "No hay ninguna criatura en ese espacio." };
    }

    const other = player[to.zone][to.slot] ?? null;

    player[to.zone][to.slot] = creature;
    player[from.zone][from.slot] = other;

    // Solo reinicia el contador de rondas quien cambia de zona.
    if (creature.boardZone !== to.zone) {
        enterZone(creature, to.zone);
    }

    if (other && other.boardZone !== from.zone) {
        enterZone(other, from.zone);
    }

    player.hasMovedCreature = true;

    // Las auras dependen de la zona (Megaraptor, Shastasaurus, ID 26...).
    const abilityEvents = refreshAuras(player);

    // Habilidades "al entrar a una zona" (ID 41).
    for (const card of [creature, other]) {
        if (card && Number(card.health) > 0) {
            abilityEvents.push(...triggerAbilities(card, "onEnterZone", { gameState, owner: player }));
        }
    }

    return {
        success: true,
        creature,
        swappedWith: other,
        from,
        to,
        abilityEvents,
        message: other
            ? `${creature.name} y ${other.name} intercambiaron de lugar.`
            : `${creature.name} se movió ${getZoneName(to.zone)}.`
    };
}

// Refuerzos: solo si NINGUNO de los dos tiene criaturas en el Campo de Batalla
// y AMBOS tienen criaturas en su Zona de Producción, estas pasan a pelear.
// Refuerzos: si NINGUNO de los dos tiene criaturas en el Campo de Batalla,
// los jugadores que tengan criaturas en su Zona de Producción las pasan a pelear.
// Así, mientras exista alguna criatura en juego, siempre hay un atacante.
function promoteProductionToBattlefield(gameState) {

    const movedCreatures = [];
    const auraEvents = [];

    const bothBattlefieldsEmpty = gameState.players.every(
        player => !player.battlefield.some(Boolean)
    );

    if (!bothBattlefieldsEmpty) {
        return { movedCreatures, auraEvents };
    }

    for (const player of gameState.players) {

        let anyMoved = false;

        for (let slot = 0; slot < BATTLEFIELD_SLOTS; slot++) {

            const creature = player.productionZone[slot];

            if (!creature) {
                continue;
            }

            player.productionZone[slot] = null;
            player.battlefield[slot] = creature;
            enterZone(creature, "battlefield");

            movedCreatures.push({ playerId: player.id, creature, slot });
            anyMoved = true;
        }

        if (anyMoved) {
            auraEvents.push(...refreshAuras(player));
        }
    }

    return { movedCreatures, auraEvents };
}

// Jugador que cierra la ronda (el último en jugar): desde su perspectiva el combate va de
// izquierda a derecha. Alterna solo cada ronda, porque quien cierra una ronda abre la siguiente.
export function combatLeader(gameState) {

    const count = gameState.players.length;

    return gameState.players[(gameState.roundFirstPlayerIndex + count - 1) % count];
}

// Posición en el orden de combate de la criatura en el espacio "slot" de "player" (menor = antes).
// Se cuenta por carriles de izquierda a derecha según el líder. La fila del rival está en espejo:
// su espacio s queda en el carril 2 - s. En un mismo carril pega antes la criatura del líder.
export function combatOrder(gameState, player, slot) {

    return player === combatLeader(gameState)
        ? slot * 2
        : (2 - slot) * 2 + 1;
}

// Calcula quién ataca a quién SIN modificar el estado del juego.
// Los golpes salen ordenados según la dirección del combate (ver combatOrder).
function planAttacks(gameState) {

    const [player1, player2] = gameState.players;

    const attacks = [];
    const hits = [];
    const counterattacks = [];
    const retaliations = [];
    const reflections = [];
    const spills = [];
    const creatureDamage = new Map();
    const piercingDamage = new Map();   // daño que ignora la Armadura, por víctima

    const addPiercing = (victim, pierces, amount) => {
        if (pierces && amount > 0) {
            piercingDamage.set(victim, (piercingDamage.get(victim) || 0) + amount);
        }
    };
    const playerDamage = new Map();
    const retaliationCount = new Map();

    const retaliationDamage = new Map(
        gameState.players.map(player => [player, calculatePlayerDamage(player)])
    );

    // El líder (quien cerró la ronda) planea primero.
    const leader = combatLeader(gameState);

    const combatants = (leader === player1 ? [player1, player2] : [player2, player1])
        .map(attacker => ({ attacker, defender: attacker === player1 ? player2 : player1 }));

    const projectedHealth = new Map();

    const ownerOf = new Map();
    for (const player of gameState.players) {
        for (const c of [...player.battlefield, ...player.productionZone].filter(Boolean)) {
            ownerOf.set(c, player);
        }
    }

    const baseHealth = creature => effectiveHealth(creature, ownerOf.get(creature)) + getCounter(creature, "armor");
    const isAlive = creature => (projectedHealth.get(creature) ?? baseHealth(creature)) > 0;
    const registerDamage = (creature, amount) => {
        projectedHealth.set(creature, (projectedHealth.get(creature) ?? baseHealth(creature)) - amount);
    };

    for (const { attacker, defender } of combatants) {

        // Las esquinas eligen objetivo primero; después el centro (cada zona lleva su cuenta).
        const picks = { all: new Set(), diverted: new Set() };
        const productionPicks = { all: new Set(), diverted: new Set() };

        for (const slot of [0, 2, 1]) {

            const attackingCreature = attacker.battlefield[slot];

            // Aturdida o congelada: no ataca.
            if (!attackingCreature || !canAct(attackingCreature)) {
                continue;
            }

            // Todo lo que genere este atacante se etiqueta con su orden de combate.
            const order = combatOrder(gameState, attacker, slot);
            const add = (list, item) => list.push({ ...item, order });

            const attack = effectiveAttack(attackingCreature, attacker);
            const hunter = huntsCorners(attackingCreature, { owner: attacker });

            let target = null;
            let targetType = null;

            // El ID 21 ignora el Campo de Batalla enemigo.
            const ignoresFront = ignoresBattlefield(attackingCreature, { owner: attacker });

            let targetSlot = ignoresFront
                ? -1
                : findBattlefieldTarget(defender.battlefield, slot, isAlive, picks, hunter);

            if (targetSlot !== -1) {

                target = defender.battlefield[targetSlot];
                targetType = "battlefield";

            } else {

                targetSlot = findBattlefieldTarget(defender.productionZone, slot, isAlive, productionPicks, hunter);

                if (targetSlot !== -1) {

                    target = defender.productionZone[targetSlot];
                    targetType = "productionZone";

                    const counterDamage = canAct(target)
                        ? calculateHitDamage(
                            effectiveAttack(target, defender), target, defender, attackingCreature, attacker
                        )
                        : 0;

                    const counterPierces = ignoresArmor(target, { owner: defender });

                    if (counterDamage > 0) {

                        // Salud que realmente pierde (no más de la que le queda).
                        const counterRemoved = Math.max(
                            0,
                            Math.min(counterDamage, projectedHealth.get(attackingCreature) ?? baseHealth(attackingCreature))
                        );

                        creatureDamage.set(
                            attackingCreature,
                            (creatureDamage.get(attackingCreature) || 0) + counterDamage
                        );

                        addPiercing(attackingCreature, counterPierces, counterDamage);

                        registerDamage(attackingCreature, counterDamage);

                        add(counterattacks, {
                            defender: target,
                            defenderPlayer: defender.id,
                            target: attackingCreature,
                            targetPlayer: attacker.id,
                            piercesArmor: counterPierces,
                            damage: counterDamage,
                            healthRemoved: counterRemoved
                        });

                        add(hits, {
                            source: target,
                            sourceOwner: defender,
                            victim: attackingCreature,
                            damage: counterDamage
                        });
                    }

                } else {

                    target = defender;
                    targetType = "player";
                }
            }

            // ID 111: reparte su Ataque entre el objetivo y la carta de detrás (o el jugador).
            const splits = targetType !== "player" && splitsDamage(attackingCreature, { owner: attacker });
            const mainAttack = splits ? Math.ceil(attack / 2) : attack;
            const spillAttack = splits ? Math.floor(attack / 2) : 0;

            const damage = calculateHitDamage(
                mainAttack, attackingCreature, attacker,
                targetType === "player" ? null : target,
                defender
            );

            const attackPierces = ignoresArmor(attackingCreature, { owner: attacker });

            // Salud que realmente se le resta al objetivo (no más de la que le queda).
            let healthRemoved = damage;

            if (targetType !== "player") {
                healthRemoved = Math.max(
                    0,
                    Math.min(damage, projectedHealth.get(target) ?? baseHealth(target))
                );
            }

            add(attacks, {
                attacker: attackingCreature,
                attackerPlayer: attacker.id,
                attackerSlot: slot,
                target,
                targetType,
                targetSlot: targetType === "player" ? null : targetSlot,
                piercesArmor: attackPierces,
                damage,
                healthRemoved
            });

            if (targetType === "player") {

                playerDamage.set(defender, (playerDamage.get(defender) || 0) + damage);

                const retaliation = calculateHitDamage(
                    retaliationDamage.get(defender) || 0, null, defender, attackingCreature, attacker
                );

                if (damage > 0 && retaliation > 0) {

                    creatureDamage.set(
                        attackingCreature,
                        (creatureDamage.get(attackingCreature) || 0) + retaliation
                    );

                    registerDamage(attackingCreature, retaliation);

                    retaliationCount.set(defender, (retaliationCount.get(defender) || 0) + 1);

                    add(retaliations, {
                        defenderPlayer: defender.id,
                        target: attackingCreature,
                        targetPlayer: attacker.id,
                        damage: retaliation
                    });

                    add(hits, {
                        source: null,
                        sourceOwner: defender,
                        victim: attackingCreature,
                        damage: retaliation
                    });
                }

            } else {

                creatureDamage.set(target, (creatureDamage.get(target) || 0) + damage);

                addPiercing(target, attackPierces, damage);

                registerDamage(target, damage);

                add(hits, {
                    source: attackingCreature,
                    sourceOwner: attacker,
                    victim: target,
                    damage
                });

                // Daño que el objetivo devuelve a sus agresores.
                const reflected = canAct(target)
                    ? getReflectDamage(target, { owner: defender })
                    : 0;

                if (reflected > 0) {

                    creatureDamage.set(
                        attackingCreature,
                        (creatureDamage.get(attackingCreature) || 0) + reflected
                    );

                    registerDamage(attackingCreature, reflected);

                    const reflectPierces = ignoresArmor(target, { owner: defender });
                    addPiercing(attackingCreature, reflectPierces, reflected);

                    add(reflections, {
                        defender: target,
                        defenderPlayer: defender.id,
                        target: attackingCreature,
                        targetPlayer: attacker.id,
                        piercesArmor: reflectPierces,
                        damage: reflected
                    });

                    add(hits, {
                        source: target,
                        sourceOwner: defender,
                        victim: attackingCreature,
                        damage: reflected
                    });
                }

                if (spillAttack > 0) {

                    const behind = targetType === "battlefield" ? defender.productionZone[targetSlot] : null;
                    const spillTarget = behind && isAlive(behind) ? behind : null;

                    const spillDamage = calculateHitDamage(
                        spillAttack, attackingCreature, attacker, spillTarget, defender
                    );

                    if (spillTarget) {

                        creatureDamage.set(spillTarget, (creatureDamage.get(spillTarget) || 0) + spillDamage);
                        addPiercing(spillTarget, attackPierces, spillDamage);
                        registerDamage(spillTarget, spillDamage);

                        add(hits, {
                            source: attackingCreature,
                            sourceOwner: attacker,
                            victim: spillTarget,
                            damage: spillDamage
                        });

                    } else {
                        playerDamage.set(defender, (playerDamage.get(defender) || 0) + spillDamage);
                    }

                    add(spills, {
                        attacker: attackingCreature,
                        attackerPlayer: attacker.id,
                        target: spillTarget ?? defender,
                        targetType: spillTarget ? "creature" : "player",
                        piercesArmor: attackPierces,
                        damage: spillDamage
                    });
                }
            }
        }
    }

    // Ordenar según la dirección del combate (el orden es estable: dentro de un mismo
    // atacante se conserva la secuencia de golpe, contraataque y reflejo).
    const byOrder = (a, b) => a.order - b.order;

    for (const list of [attacks, hits, counterattacks, retaliations, reflections, spills]) {
        list.sort(byOrder);
    }

    return {
        attacks, hits, counterattacks, retaliations, reflections, spills,
        creatureDamage, playerDamage, retaliationCount, piercingDamage
    };
}

// Quién va a pegar y quién va a recibir daño según un plan de ataques.
function getEngagements(plan) {

    const willAttack = new Set();
    const willBeHit = new Set();

    for (const attack of plan.attacks) {

        if (attack.damage <= 0) {
            continue;
        }

        willAttack.add(attack.attacker);

        if (attack.targetType !== "player") {
            willBeHit.add(attack.target);
        }
    }

    for (const counter of plan.counterattacks) {
        willAttack.add(counter.defender);
        willBeHit.add(counter.target);
    }

    for (const retaliation of plan.retaliations) {
        willBeHit.add(retaliation.target);
    }

    for (const reflection of plan.reflections) {
        willBeHit.add(reflection.target);
    }

    for (const spill of plan.spills) {
        if (spill.targetType === "creature") {
            willBeHit.add(spill.target);
        }
    }

    return { willAttack, willBeHit };
}

// Daño sobrante mínimo para que traspase a la carta de detrás.
const OVERKILL_THRESHOLD = 5;

// Daño sobrante: cuando una criatura cae con OVERKILL_THRESHOLD o más puntos de daño de más,
// el resto pasa a la carta de su mismo carril en la Zona de Producción (solo si cayó del
// Campo de Batalla y esa carta sigue en pie). Si no hay carta, va directo al jugador.
// Si la carta de detrás también cae con suficiente sobrante, el daño sigue hacia el jugador.
// Devuelve la lista de traspasos para animarlos.
function resolveOverkill(gameState, defeatedCreatures, abilityEvents) {

    const overflows = [];
    const queue = [...defeatedCreatures];   // crece si el daño sigue pasando

    for (let i = 0; i < queue.length; i++) {

        const defeat = queue[i];

        if (!(defeat.overkill >= OVERKILL_THRESHOLD)) {
            continue;
        }

        const owner = gameState.players.find(player => player.id === defeat.playerId);

        // Habilidades que impiden que el sobrante traspase.
        if (blocksOverkill(defeat.creature, { owner })) {
            continue;
        }

        const back = defeat.zone === "battlefield"
            ? owner.productionZone[defeat.slot]
            : null;

        // Directo al jugador.
        if (!back || Number(back.health) <= 0) {

            owner.health -= defeat.overkill;

            overflows.push({
                from: defeat.creature,
                playerId: owner.id,
                targetType: "player",
                target: owner,
                damage: defeat.overkill
            });

            continue;
        }

        // A la carta de detrás (con las reducciones de daño del objetivo).
        const passedDamage = calculateHitDamage(
            defeat.overkill,
            defeat.killer ?? null,
            defeat.killerOwner ?? null,
            back,
            owner,
            false   // el % infligido del atacante ya se aplicó en el golpe original
        );

        // Si las reducciones lo anulan por completo, no pasa nada.
        if (passedDamage <= 0) {
            continue;
        }

        // La Armadura absorbe primero (salvo que el golpe original la ignore).
        const piercesArmor = Boolean(defeat.killer) &&
            ignoresArmor(defeat.killer, { owner: defeat.killerOwner });

        const { absorbed, toHealth } = absorbWithArmor(back, passedDamage, piercesArmor ? passedDamage : 0);

        back.health = Number(back.health) - toHealth;

        overflows.push({
            from: defeat.creature,
            playerId: owner.id,
            targetType: "creature",
            target: back,
            damage: passedDamage,
            armorAbsorbed: absorbed
        });

        // Sobrevivió: el sobrante no la derrota.
        if (Number(back.health) > 0) {
            abilityEvents.push(...damagedEvents(gameState, back, owner, defeat.killer ?? null, passedDamage, "combat"));
            continue;
        }

        // ¿Evita caer? (no, si el golpe original era de una criatura con el ID 106)
        const pierced = Boolean(defeat.killer) &&
            ignoresDefenses(defeat.killer, { owner: defeat.killerOwner });

        const saved = pierced ? [] : triggerAbilities(back, "onWouldDie", { gameState, owner });

        if (saved.length > 0) {
            abilityEvents.push(...saved);
            continue;
        }

        // Sobrante de ESTA carta, antes de que sendToGraveyard restaure su Salud.
        const overkill = Math.max(0, -Number(back.health));

        owner.productionZone[defeat.slot] = null;
        abilityEvents.push(...sendToGraveyard(owner, back, gameState, defeat.slot));

        // El sobrante cuenta como derrota de quien dio el golpe final.
        if (defeat.killer) {

            abilityEvents.push(...triggerAbilities(defeat.killer, "onKill", {
                gameState,
                owner: defeat.killerOwner,
                victim: back
            }));

            abilityEvents.push(...triggerAbilities(back, "onKilledBy", {
                gameState,
                owner,
                attacker: defeat.killer
            }));
        }

        const next = {
            playerId: owner.id,
            creature: back,
            zone: "productionZone",
            slot: defeat.slot,
            cause: "overkill",
            overkill,
            killer: defeat.killer ?? null,
            killerOwner: defeat.killerOwner ?? null
        };

        defeatedCreatures.push(next);
        queue.push(next);
    }

    return overflows;
}

// Adrenalina: una criatura que cae en combate por el golpe de otra le devuelve a esa
// agresora daño igual a su adrenalina. Se resuelve cuando ya cayeron todas las
// derrotadas (y el daño sobrante). Si la agresora también cayó, no se activa.
// Devuelve los golpes para animarlos; si la agresora cae, se añade a defeatedCreatures.
function resolveAdrenaline(gameState, defeatedCreatures, abilityEvents) {

    const hits = [];

    // Copia: las que caigan por adrenalina no encadenan otra.
    for (const defeat of [...defeatedCreatures]) {

        const adrenaline = takeDeathCounters(defeat.creature)?.adrenaline ?? 0;
        const { killer, killerOwner } = defeat;

        // Sin adrenalina, o sin criatura asesina (herramientas, estados, terreno...).
        if (!(adrenaline > 0) || !killer || !killerOwner) {
            continue;
        }

        // La agresora debe seguir en pie en el tablero.
        if (!boardCreatures(killerOwner).includes(killer) || Number(killer.health) <= 0) {
            continue;
        }

        const carrierOwner = gameState.players.find(player => player.id === defeat.playerId);

        // Sin fuente: no suma el % infligido de la caída, y las reducciones
        // condicionadas al atacante (Brontosaurus) no aplican. Las demás sí.
        const damage = calculateHitDamage(adrenaline, null, carrierOwner, killer, killerOwner);

        const { absorbed, toHealth } = absorbWithArmor(killer, damage);

        killer.health = Number(killer.health) - toHealth;

        const hit = {
            carrier: defeat.creature,
            carrierPlayerId: defeat.playerId,
            target: killer,
            targetPlayerId: killerOwner.id,
            adrenaline,
            damage,
            armorAbsorbed: absorbed,
            defeated: false
        };

        hits.push(hit);

        if (killer.health > 0) {
            abilityEvents.push(...damagedEvents(gameState, killer, killerOwner, defeat.creature, damage, "combat"));
            continue;
        }

        // ¿Evita caer?
        const saved = triggerAbilities(killer, "onWouldDie", { gameState, owner: killerOwner });

        if (saved.length > 0) {
            abilityEvents.push(...saved);
            continue;
        }

        const zone = killerOwner.battlefield.includes(killer) ? "battlefield" : "productionZone";
        const slot = killerOwner[zone].indexOf(killer);

        killerOwner[zone][slot] = null;
        abilityEvents.push(...sendToGraveyard(killerOwner, killer, gameState, slot));

        hit.defeated = true;

        // overkill: 0 -> no activa el daño sobrante.
        defeatedCreatures.push({
            playerId: killerOwner.id,
            creature: killer,
            zone,
            slot,
            cause: "adrenaline",
            overkill: 0,
            killer: null,
            killerOwner: null
        });
    }

    return hits;
}

// Resolver los enfrentamientos del Campo de Batalla.
export function resolveBattlefieldCombat(gameState) {

    // Arreglo de todas las habilidades que se activan.
    const abilityEvents = [];

    // Regla de desbloqueo: antes del cálculo, pasar Producción -> Batalla.
    const { movedCreatures, auraEvents } = promoteProductionToBattlefield(gameState);
    abilityEvents.push(...auraEvents);

    // Solo hay combate si alguno de los dos tiene criaturas en batalla.
    const anyCreatures = gameState.players.some(
        player => player.battlefield.some(Boolean)
    );

    if (!anyCreatures) {
        return {
            success: false,
            message: "No hay criaturas en el Campo de Batalla."
        };
    }

    gameState.inCombat = true;   // las habilidades lo consultan (aturdimiento)

    const [player1, player2] = gameState.players;
    const passiveBefore = capturePassives(gameState);

    // Efectos del Terreno activo "al inicio del combate" (antes que las habilidades de las
    // criaturas). Si dejan a alguna sin Salud, cae antes de que empiece el combate.
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            abilityEvents.push(...triggerTerrain(creature, "onCombatStart", { gameState, owner: player }));
        }
    }

    const terrainDefeated = removeDefeatedCreatures(gameState, abilityEvents, "terrain");

    // Habilidades "al inicio del combate".
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            abilityEvents.push(...triggerAbilities(creature, "onCombatStart", {
                gameState,
                owner: player,
                summonCreature: (name, slot) => summonCreature(gameState, player, name, slot)
            }));
        }
    }

    // 1. Simulacro: quién va a pegar y quién va a recibir daño.
    const preview = planAttacks(gameState);
    const engaged = getEngagements(preview);

    // A quién va a atacar cada criatura (null si va contra el jugador): habilidades "antes de atacar".
    const targetOf = attacker => {
        const attack = preview.attacks.find(entry => entry.attacker === attacker);
        return attack && attack.targetType !== "player" ? attack.target : null;
    };

    // 2. Habilidades "antes de atacar".
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            abilityEvents.push(...triggerAbilities(creature, "onBeforeAttack", {
                gameState,
                owner: player,
                engaged,
                targetOf
            }));
        }
    }

    // Quiénes están congeladas al planear el combate (las que se congelen
    // durante el combate no se descongelan con los golpes de este mismo combate).
    const frozenAtPlan = new Set(
        gameState.players.flatMap(player => boardCreatures(player).filter(isFrozen))
    );

    // 3. Plan real, con las estadísticas ya mejoradas.
    const {
        attacks, hits, counterattacks, retaliations, reflections, spills,
        creatureDamage, playerDamage, retaliationCount, piercingDamage
    } = planAttacks(gameState);

    // Habilidades "al golpear": una vez por cada ataque que conecta.
    for (const attack of attacks) {

        if (attack.damage <= 0) {
            continue;
        }

        const owner = attack.attackerPlayer === player1.id ? player1 : player2;

        abilityEvents.push(...triggerAbilities(attack.attacker, "onHit", {
            gameState,
            owner,
            victim: attack.target,   // criatura o jugador
            damage: attack.damage,    // <-- NUEVO
            healthRemoved: attack.healthRemoved
        }));

        // Habilidades "al ser golpeado": reaccionan al agresor.
        if (attack.targetType !== "player") {

            const defenderOwner = owner === player1 ? player2 : player1;

            abilityEvents.push(...triggerAbilities(attack.target, "onHitBy", {
                gameState,
                owner: defenderOwner,
                attacker: attack.attacker
            }));
        }
    }

    // Los contraataques de la Zona de Producción también son golpes.
    for (const counter of counterattacks) {

        const counterOwner = counter.defenderPlayer === player1.id ? player1 : player2;
        const struckOwner = counterOwner === player1 ? player2 : player1;

        abilityEvents.push(...triggerAbilities(counter.defender, "onHit", {
            gameState,
            owner: counterOwner,
            victim: counter.target,
            damage: counter.damage,
            healthRemoved: counter.healthRemoved
        }));

        abilityEvents.push(...triggerAbilities(counter.target, "onHitBy", {
            gameState,
            owner: struckOwner,
            attacker: counter.defender
        }));
    }

    // Salud + Armadura antes del daño, para saber quién dio el golpe final.
    const startHealth = new Map(
        [...creatureDamage.keys()].map(creature => [
            creature,
            Number(creature.health) + getCounter(creature, "armor")
        ])
    );

    // Armadura de cada golpeada antes de absorber (la interfaz la usa para animar).
    const armorBefore = new Map(
        [...creatureDamage.keys()].map(creature => [creature, getCounter(creature, "armor")])
    );

    // Aplicar daño a todas las criaturas simultáneamente: la Armadura absorbe primero.
    for (const [creature, damage] of creatureDamage) {

        const { toHealth } = absorbWithArmor(creature, damage, piercingDamage.get(creature) ?? 0);

        creature.health = Number(creature.health) - toHealth;
    }

    // Aplicar daño directo a los jugadores.
    for (const [player, damage] of playerDamage) {

        player.health -= damage;
    }

    // Habilidades "tras aplicar el daño" (ID 52): lo ganado ya no se gasta con este mismo golpe.
    // Si la portadora cayó en este combate, no gana nada.
    const resolvedHits = [
        ...attacks
            .filter(attack => attack.damage > 0)
            .map(attack => ({
                creature: attack.attacker,
                ownerId: attack.attackerPlayer,
                victim: attack.target,
                damage: attack.damage,
                healthRemoved: attack.healthRemoved
            })),
        ...counterattacks.map(counter => ({
            creature: counter.defender,
            ownerId: counter.defenderPlayer,
            victim: counter.target,
            damage: counter.damage,
            healthRemoved: counter.healthRemoved
        }))
    ];

    for (const hit of resolvedHits) {

        const hitOwner = hit.ownerId === player1.id ? player1 : player2;

        abilityEvents.push(...triggerAbilities(hit.creature, "onHitResolved", {
            gameState,
            owner: hitOwner,
            victim: hit.victim,
            damage: hit.damage,
            healthRemoved: hit.healthRemoved
        }));
    }

    // Habilidades "al recibir daño" (ID 110): una vez por cada golpe que llegó a una criatura viva.
    for (const hit of hits) {

        const victim = hit.victim;

        if (!victim || !(hit.damage > 0) || Number(victim.health) <= 0) {
            continue;
        }

        const victimOwner = gameState.players.find(p => boardCreatures(p).includes(victim));

        if (!victimOwner) {
            continue;
        }

        abilityEvents.push(...damagedEvents(gameState, victim, victimOwner, hit.source, hit.damage, "combat"));
    }

    // Desgastar las herramientas que respondieron al golpe.
    const brokenTools = [];

    for (const [player, times] of retaliationCount) {
        wearDamageTools(player, times, brokenTools);
    }

    // Retirar criaturas derrotadas después de aplicar todo el daño, en el orden del combate
    // (carril de izquierda a derecha según el líder; Campo de Batalla antes que Producción).
    const defeatedCreatures = [];
    const fallen = [];

    for (const player of gameState.players) {
        for (const zoneName of ["battlefield", "productionZone"]) {
            player[zoneName].forEach((creature, i) => {

                if (creature && creatureDamage.has(creature) && creature.health <= 0) {
                    fallen.push({ player, zoneName, i, creature });
                }
            });
        }
    }

    fallen.sort((a, b) =>
        combatOrder(gameState, a.player, a.i) - combatOrder(gameState, b.player, b.i) ||
        (a.zoneName === b.zoneName ? 0 : a.zoneName === "battlefield" ? -1 : 1)
    );

    for (const { player, zoneName, i, creature } of fallen) {

        // Una caída anterior pudo curarla (aura, "al retirarse"...) o ya no estar ahí.
        if (player[zoneName][i] !== creature || creature.health > 0) {
            continue;
        }

        // ¿Evita caer? Si el golpe final es de una criatura con el ID 106, no cuenta.
        const killingHit = findKillingHit(hits, creature, startHealth.get(creature));
        const pierced = Boolean(killingHit?.source) &&
            ignoresDefenses(killingHit.source, { owner: killingHit.sourceOwner });

        const saved = pierced ? [] : triggerAbilities(creature, "onWouldDie", { gameState, owner: player });

        if (saved.length > 0) {
            abilityEvents.push(...saved);
            continue;
        }

        // Daño que sobró (antes de que sendToGraveyard restaure su Salud).
        const overkill = Math.max(0, -Number(creature.health));

        player[zoneName][i] = null;

        abilityEvents.push(...sendToGraveyard(player, creature, gameState, i));

        defeatedCreatures.push({
            playerId: player.id,
            creature,
            zone: zoneName,
            slot: i,
            overkill
        });
    }

    // Habilidades "al derrotar": se resuelven cuando ya se retiró a todas las derrotadas.
    //const abilityEvents = [];

    for (const defeat of defeatedCreatures) {

        const hit = findKillingHit(
            hits,
            defeat.creature,
            startHealth.get(defeat.creature)
        );

        defeat.killer = hit?.source ?? null;

        defeat.killerOwner = hit?.sourceOwner ?? null;

        if (!hit?.source) {
            continue;
        }

        abilityEvents.push(...triggerAbilities(hit.source, "onKill", {
            gameState,
            owner: hit.sourceOwner,
            victim: defeat.creature
        }));

        // Habilidades "al ser derrotada por": reaccionan a quien dio el golpe final.
        const defeatedOwner = gameState.players.find(player => player.id === defeat.playerId);

        abilityEvents.push(...triggerAbilities(defeat.creature, "onKilledBy", {
            gameState,
            owner: defeatedOwner,
            attacker: hit.source
        }));
    }

    // Daño sobrante de las criaturas derrotadas.
    const overflows = resolveOverkill(gameState, defeatedCreatures, abilityEvents);

    // Adrenalina de las criaturas que cayeron (después del daño sobrante).
    const adrenalineHits = resolveAdrenaline(gameState, defeatedCreatures, abilityEvents);

    resolveSuccessions(gameState, abilityEvents);

    // Las mejoras temporales terminan con el combate.
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {

            const changes = expireTemporaryBonuses(creature);

            if (changes) {
                abilityEvents.push({
                    type: "stats",
                    trigger: "temporaryEnd",
                    playerId: player.id,
                    creature,
                    changes
                });
            }
        }
    }

    // Estados: quemadura, veneno, aturdimiento y congelación.
    const statusResult = resolveStatusEffects(gameState, { frozenAtPlan, creatureDamage });
    abilityEvents.push(...statusResult.abilityEvents);

    // Habilidades "al terminar el combate" (ID 110 y 111).
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            abilityEvents.push(...triggerAbilities(creature, "onCombatEnd", { gameState, owner: player }));
        }
    }

    // ID 123 y 124: transformaciones por Salud.
    abilityEvents.push(...resolveHealthTransforms(gameState));

    gameState.inCombat = false;

    // Bonos pasivos que cambiaron durante el combate (por ejemplo, el ID 46).
    abilityEvents.push(...passiveChangeEvents(gameState, passiveBefore));

    return {
        success: true,
        attacks,
        movedCreatures,
        counterattacks,
        retaliations,
        reflections,
        spills,
        brokenTools,
        defeatedCreatures,
        abilityEvents,
        statusEvents: statusResult.statusEvents,
        statusDefeated: statusResult.defeatedCreatures, overflows, terrainDefeated, adrenalineHits, armorBefore,
        playerDamage: Object.fromEntries(
            [...playerDamage].map(([player, damage]) => [
                player.id,
                damage
            ])
        )
    };
}


// Retirar una herramienta que ha perdido toda su durabilidad.
export function toolCardBreaks(player, zone, space = null) {

    if (zone === "toolbelt") {

        if (
            !Number.isInteger(space) ||
            space < 0 ||
            space >= player.toolbelt.length
        ) {
            return {
                success: false,
                message: "El espacio seleccionado no es válido."
            };
        }

        const [brokenTool] = player.toolbelt.splice(space, 1);

        return {
            success: true,
            item: brokenTool
        };
    }

    if (zone === "tamingSlot") {

        if (!player.tamingSlot) {
            return {
                success: false,
                message: "El Espacio de Domesticación está vacío."
            };
        }

        const brokenTool = player.tamingSlot;
        player.tamingSlot = null;

        return {
            success: true,
            item: brokenTool
        };
    }

    return {
        success: false,
        message: "La zona indicada no es válida."
    };
}

// ID 75: al empezar el turno, una carta al azar de la mano rival se revela a su dueña.
// Una sola vez por turno, sin importar cuántas criaturas tengan la habilidad.
function pickTurnReveal(gameState, player) {

    const rival = gameState.players.find(p => p !== player);

    const source = player.battlefield.find(card =>
        card &&
        Number(card.health) > 0 &&
        canAct(card) &&
        hasAbilityTemplate(card, "revealOpponentCard")
    );

    if (!source || !rival || rival.hand.length === 0) {
        return null;
    }

    // random() (no Math.random): los dos clientes eligen la misma carta.
    const card = rival.hand[Math.floor(random() * rival.hand.length)];

    return { playerId: player.id, card, source };
}

// Finalizar el turno y pasar al siguiente jugador.
export function endTurn(gameState, nextPlayerIndex = null) {

    // Si se especificó un jugador, utilizarlo.
    // De lo contrario, continuar con el siguiente jugador.
    gameState.currentPlayerIndex = nextPlayerIndex ??
        (gameState.currentPlayerIndex + 1) % gameState.players.length;

    gameState.currentPlayer =
        gameState.players[gameState.currentPlayerIndex];

    gameState.turnNumber++;

    // Los turnos posteriores sí roban una carta.
    startTurn(gameState.currentPlayer, true);

    // ID 75: se decide tras robar carta.
    gameState.reveal = pickTurnReveal(gameState, gameState.currentPlayer);

    return gameState;
}

// ¿Le queda alguna carta en mazo, mano, domesticación o tablero?
function hasAnyCard(player) {
    return player.deck.length > 0 ||
        player.hand.length > 0 ||
        player.tamingTargets.some(Boolean) ||
        boardCreatures(player).length > 0;
}

// Comprobar si la partida terminó (se llama al final de cada ronda).
// gameOverReason: "health" | "noCards" | "tiebreak"
function checkGameOver(gameState) {

    // 1. Salud: si ambos llegan a 0 en la misma ronda, es empate.
    const defeated = gameState.players.filter(player => player.health <= 0);

    if (defeated.length > 0) {

        gameState.gameOver = true;
        gameState.gameOverReason = "health";

        gameState.winner = defeated.length === 1
            ? gameState.players.find(player => player.health > 0)
            : null; // Empate.

        return true;
    }

    // 2. Cartas: quien se queda sin ninguna pierde.
    const outOfCards = gameState.players.filter(player => !hasAnyCard(player));

    if (outOfCards.length === 0) {
        return false;
    }

    gameState.gameOver = true;

    if (outOfCards.length === 1) {

        gameState.gameOverReason = "noCards";
        gameState.winner = gameState.players.find(player => player !== outOfCards[0]);

        return true;
    }

    // Ambos sin cartas: desempate por salud.
    gameState.gameOverReason = "tiebreak";

    const [first, second] = gameState.players;

    gameState.winner = first.health === second.health
        ? null
        : first.health > second.health ? first : second;

    return true;
}

// Criaturas que están en el tablero (Campo de Batalla y Zona de Producción).
function boardCreatures(player) {
    return [
        ...player.battlefield.filter(Boolean),
        ...player.productionZone.filter(Boolean)
    ];
}

// Eventos de "recibir daño": la propia criatura (onDamaged) y sus aliadas (onAllyDamaged).
function damagedEvents(gameState, victim, owner, source, damage, damageSource) {

    const allies = boardCreatures(owner).filter(ally => ally !== victim && Number(ally.health) > 0);

    return [
        ...triggerAbilities(victim, "onDamaged", { gameState, owner, source, damage }),
        ...allies.flatMap(ally => triggerAbilities(ally, "onAllyDamaged", { gameState, owner, victim, source, damage }))
    ].map(event => ({ ...event, damageSource }));
}

// Bonos pasivos actuales de cada criatura del tablero.
function capturePassives(gameState) {

    const passives = new Map();

    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            passives.set(creature, {
                attack: getAttackBonus(creature, { owner: player }),
                health: getHealthBonus(creature, { owner: player })
            });
        }
    }

    return passives;
}

// Eventos visuales con lo que cambió respecto a una captura anterior.
function passiveChangeEvents(gameState, before) {

    const events = [];

    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {

            const previous = before.get(creature);

            if (!previous) {
                continue;
            }

            const changes = {};

            const deltaAttack = getAttackBonus(creature, { owner: player }) - previous.attack;
            const deltaHealth = getHealthBonus(creature, { owner: player }) - previous.health;

            if (deltaAttack) changes.attack = deltaAttack;
            if (deltaHealth) changes.health = deltaHealth;

            if (Object.keys(changes).length > 0) {
                events.push({
                    type: "stats",
                    trigger: "passive",
                    playerId: player.id,
                    creature,
                    changes
                });
            }
        }
    }

    return events;
}

// Fin del combate: cobra quemadura y veneno, avanza el aturdimiento,
// descongela y retira a las criaturas que cayeron por los estados.
function resolveStatusEffects(gameState, { frozenAtPlan = new Set(), creatureDamage = new Map() } = {}) {

    const statusEvents = [];
    const abilityEvents = [];
    const defeatedCreatures = [];

    const bleedEnded = new Set();

    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {

            // Estaba congelada al empezar el combate y recibió daño en él.
            const thawedByCombat =
                frozenAtPlan.has(creature) && (creatureDamage.get(creature) ?? 0) > 0;

            const events = advanceStatuses(creature, player, {
                thawedByCombat,
                bleedHeals: bleedHeals(creature, { owner: player })
            });

            statusEvents.push(...events);

            const rival = gameState.players.find(other => other !== player);

            for (const tick of events) {

                // Los ticks que curan (ID 112) no son daño.
                if (tick.action !== "tick" || tick.heal) {
                    continue;
                }

                // ID 110 y 124: daño por estados.
                if (Number(creature.health) > 0) {
                    abilityEvents.push(...damagedEvents(gameState, creature, player, null, tick.amount, "status"));
                }

                // ID 31: reacción de las rivales al Sangrado.
                if (tick.status !== "bleed") {
                    continue;
                }

                for (const carrier of boardCreatures(rival)) {
                    abilityEvents.push(...triggerAbilities(carrier, "onRivalBleedTick", {
                        gameState,
                        owner: rival,
                        victim: creature
                    }));
                }
            }

            if (events.some(event => event.action === "remove" && event.status === "bleed")) {
                bleedEnded.add(player);
            }
        }
    }

    // Sin Sangrado, las auras de Salud que se quedaron pendientes se aplican.
    for (const player of bleedEnded) {
        abilityEvents.push(...refreshAuras(player));
    }

    // Retirar las que se quedaron sin Salud.
    for (const player of gameState.players) {
        for (const zoneName of ["battlefield", "productionZone"]) {

            const cards = player[zoneName];

            for (let i = 0; i < cards.length; i++) {

                const creature = cards[i];

                if (!creature || creature.health > 0) {
                    continue;
                }

                // ¿Evita caer? ("Evita ser enviado al Cementerio una vez")
                const saved = triggerAbilities(creature, "onWouldDie", { gameState, owner: player });

                if (saved.length > 0) {
                    abilityEvents.push(...saved);
                    continue;
                }

                cards[i] = null;
                abilityEvents.push(...sendToGraveyard(player, creature, gameState, i));
                defeatedCreatures.push({ playerId: player.id, creature, zone: zoneName, cause: "status" });
            }
        }
    }

    resolveSuccessions(gameState, abilityEvents);

    return { statusEvents, abilityEvents, defeatedCreatures };
}

// Después del combate: habilidades de fin de ronda, bajas por desgaste
// y avance del contador de rondas en zona.
function resolveRoundEndEffects(gameState) {

    const abilityEvents = [];
    const defeatedCreatures = [];

    // Criaturas que ya cambiaron de zona en esta ronda.
    const moved = new Set();

    // Bonos pasivos antes de resolver la ronda, para poder mostrar cómo cambian.
    const passiveBefore = capturePassives(gameState);

    // 1. Habilidades "al final de la ronda".
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            abilityEvents.push(...triggerAbilities(creature, "onRoundEnd", {
                gameState,
                owner: player,
                moved
            }));
        }
    }

    // 2. Retirar las criaturas que se quedaron sin Salud.
    for (const player of gameState.players) {

        for (let i = 0; i < player.battlefield.length; i++) {

            const creature = player.battlefield[i];

            if (creature && creature.health <= 0) {
                // ¿Evita caer? ("Evita ser enviado al Cementerio una vez")
                const saved = triggerAbilities(creature, "onWouldDie", { gameState, owner: player });

                if (saved.length > 0) {
                    abilityEvents.push(...saved);
                    continue;
                }
                player.battlefield[i] = null;
                abilityEvents.push(...sendToGraveyard(player, creature, gameState, i));
                defeatedCreatures.push({ playerId: player.id, creature, zone: "battlefield" });
            }
        }

        for (let i = 0; i < player.productionZone.length; i++) {

            const creature = player.productionZone[i];

            if (creature && creature.health <= 0) {
                // ¿Evita caer? ("Evita ser enviado al Cementerio una vez")
                const saved = triggerAbilities(creature, "onWouldDie", { gameState, owner: player });

                if (saved.length > 0) {
                    abilityEvents.push(...saved);
                    continue;
                }
                player.productionZone[i] = null;
                abilityEvents.push(...sendToGraveyard(player, creature, gameState, i));
                defeatedCreatures.push({ playerId: player.id, creature, zone: "productionZone" });
            }
        }
    }

    resolveSuccessions(gameState, abilityEvents);

    // 3. Una ronda más en su zona para las que siguen en el tablero.
    for (const player of gameState.players) {
        for (const creature of boardCreatures(player)) {
            creature.roundsInZone = (creature.roundsInZone ?? 0) + 1;
            creature.allySummonUsed = false;
            creature.allyHealUses = 0;        // ID 124: vuelve a tener 2 usos
        }
    }

    abilityEvents.push(...passiveChangeEvents(gameState, passiveBefore));
    abilityEvents.push(...resolveHealthTransforms(gameState));

    return { abilityEvents, defeatedCreatures };
}

// Fin de ronda: el Terreno en juego pierde 1 de duración. Al llegar a 0 se va al
// Cementerio de quien lo colocó y el espacio queda libre.
function tickTerrain(gameState) {

    const terrain = gameState.terrain;

    if (!terrain) {
        return null;
    }

    const { card, owner } = terrain;
    const current = Number(card.actualDuration ?? card.duration);

    // Sin duración numérica no caduca.
    if (!Number.isFinite(current)) {
        return null;
    }

    card.actualDuration = Math.max(0, current - 1);

    const expired = card.actualDuration <= 0;
    let auraEvents = [];

    if (expired) {
        discardTerrain({ card, owner });
        auraEvents = setTerrain(gameState, null);   // sus auras se retiran
    }

    return { card, owner, expired, auraEvents };
}

// Cada cuántas rondas se entrega 1 de Combustible a ambos jugadores.
export const GASOLINE_EVERY = 3;

// Rondas que faltan para la siguiente entrega (contando la que está en curso).
export function roundsUntilGasoline(gameState) {
    return GASOLINE_EVERY - ((gameState?.roundNumber ?? 0) % GASOLINE_EVERY);
}

// Se llama al cerrar la ronda (con roundNumber ya incrementado). No pasa del límite.
function grantRoundGasoline(gameState) {

    if (gameState.roundNumber % GASOLINE_EVERY !== 0) {
        return [];
    }

    return gameState.players.map(player => {

        const current = player.gasoline ?? 0;
        const added = Math.max(0, Math.min(1, GASOLINE_LIMIT - current));

        player.gasoline = current + added;

        return { playerId: player.id, amount: added };
    });
}

// Resolver todo lo que ocurre cuando ambos jugadores terminan un turno:
// primero la producción (y el desgaste de herramientas) y después el combate.
function resolveRoundEnd(gameState) {

    // Cartas en el Cementerio antes de resolver la ronda.
    const graveyardBefore = gameState.players.map(player => player.graveyard.length);

    const production = gameState.players.map(player => ({
        playerId: player.id,
        ...turnProduction(player)
    }));

    const combatResult = resolveBattlefieldCombat(gameState);
    const roundEndResult = resolveRoundEndEffects(gameState);

    // Si alguien llegó a 0 de salud en el combate, todo se detiene
    if (gameState.players.some(player => player.health <= 0)) {
        return {
            production,
            combatResult,
            roundEndResult: null,
            penalties: [],
            terrain: null
        };
    }

    // Cartas perdidas en esta ronda (combate, estados y desgaste).
    const losses = gameState.players.map(
        (player, index) => player.graveyard.length - graveyardBefore[index]
    );

    const penalties = resolveCardLossPenalty(gameState, losses);

    // El Terreno pierde 1 de duración al terminar el combate de la ronda.
    const terrain = tickTerrain(gameState);

    gameState.roundNumber++;

    const gasoline = grantRoundGasoline(gameState);

    return {
        production,
        combatResult,
        roundEndResult,
        penalties,
        terrain,
        gasoline
    };
}

// Regla de desventaja:
//  - 3 o más cartas perdidas en una ronda: -3 de vida (a cada jugador por separado).
//  - Cada 5 cartas en el Cementerio durante la partida: -1 de vida.
const ROUND_LOSS_LIMIT = 3;
const ROUND_LOSS_DAMAGE = 3;   // daño al llegar al límite
const ROUND_LOSS_EXTRA = 1;    // daño extra por cada carta perdida por encima del límite
const TOTAL_LOSS_STEP = 5;

function resolveCardLossPenalty(gameState, losses) {

    const penalties = [];

    gameState.players.forEach((player, index) => {

        const lost = losses[index];

        if (lost >= ROUND_LOSS_LIMIT) {

            const damage = ROUND_LOSS_DAMAGE + (lost - ROUND_LOSS_LIMIT) * ROUND_LOSS_EXTRA;

            player.health -= damage;

            penalties.push({ playerId: player.id, reason: "round", lost, damage });
        }

        // Hitos de 5 cartas perdidas en toda la partida (no se cobran dos veces).
        const milestones = Math.floor(player.graveyard.length / TOTAL_LOSS_STEP);
        const fresh = milestones - (player.lossMilestones ?? 0);

        if (fresh > 0) {

            player.lossMilestones = milestones;
            player.health -= fresh;

            penalties.push({
                playerId: player.id,
                reason: "total",
                total: player.graveyard.length,
                damage: fresh
            });
        }
    });

    return penalties;
}

// Cartas que le faltan a un jugador para el siguiente daño por Cementerio (cada TOTAL_LOSS_STEP).
// 0 = ya alcanzó el hito y se cobra al cerrar la ronda.
// graveyardCount: permite mostrar el valor a mitad de una animación.
export function cardsUntilLossDamage(player, graveyardCount = player.graveyard.length) {
    const next = ((player.lossMilestones ?? 0) + 1) * TOTAL_LOSS_STEP;
    return Math.max(0, next - graveyardCount);
}

export function endPlayerTurn(gameState) {

    // Una partida terminada no admite más turnos.
    if (gameState.gameOver) {
        return {
            gameState,
            roundEnded: false,
            roundResult: null,
            combatResult: null,
            roundEndResult: null,
            gameOver: true,
            winner: gameState.winner
        };
    }

    // Habilidades "al terminar el turno" (ID 22): solo las del jugador que termina,
    // antes de resolver la ronda, para que cuenten en el combate que sigue.
    const turnEndEvents = [];
    const endingPlayer = gameState.currentPlayer;

    for (const creature of boardCreatures(endingPlayer)) {
        turnEndEvents.push(...triggerAbilities(creature, "onTurnEnd", { gameState, owner: endingPlayer }));
    }

    const nextPlayerIndex =
        (gameState.currentPlayerIndex + 1) % gameState.players.length;

    // La ronda termina cuando el siguiente jugador
    // sería quien inició la ronda actual.
    const roundEnded =
        nextPlayerIndex === gameState.roundFirstPlayerIndex;

    let roundResult = null;

    if (roundEnded) {

        // Resolver producción, combate y efectos de fin de ronda.
        roundResult = resolveRoundEnd(gameState);

        // Si alguien llegó a 0 de salud, termina la partida.
        if (checkGameOver(gameState)) {
            return {
                gameState,
                roundEnded,
                roundResult,
                turnEndEvents,
                combatResult: roundResult.combatResult,
                roundEndResult: roundResult.roundEndResult,
                gameOver: true,
                winner: gameState.winner
            };
        }

        // El jugador que acaba de terminar será el primero
        // de la siguiente ronda.
        gameState.roundFirstPlayerIndex =
            gameState.currentPlayerIndex;

        // El mismo jugador comienza la siguiente ronda.
        endTurn(gameState, gameState.roundFirstPlayerIndex);

    } else {

        // Todavía falta el turno del otro jugador.
        endTurn(gameState, nextPlayerIndex);
    }

    return {
        gameState,
        roundEnded,
        roundResult,
        turnEndEvents,
        combatResult: roundResult?.combatResult ?? null,
        roundEndResult: roundResult?.roundEndResult ?? null,
        gameOver: false,
        winner: null
    };
}

// Rendirse: quien tiene el turno cede la victoria al otro jugador.
export function surrender(gameState) {

    if (gameState.gameOver) {
        return { success: false, message: "La partida ya terminó." };
    }

    const loser = gameState.currentPlayer;
    const winner = gameState.players.find(player => player !== loser) ?? null;

    gameState.gameOver = true;
    gameState.gameOverReason = "surrender";
    gameState.winner = winner;

    return { success: true, gameOver: true, winner, loser };
}

// El Combustible no es un recurso: al fabricarlo sube player.gasoline (la barra).
const GASOLINE_ITEM = "Combustible";

function craftGasoline(player, item) {

    const current = player.gasoline ?? 0;

    if (current >= GASOLINE_LIMIT) {
        return { success: false, message: `Ya tienes el máximo de ${item.name}.` };
    }

    if (!hasEnoughResources(player, item.cost)) {
        return { success: false, message: `No tienes suficientes recursos para fabricar ${item.name}.` };
    }

    spendResources(player, item.cost);

    // Si la cantidad rebasa el límite, solo se suma lo que cabe.
    const quantity = Number(item.quantity) || 1;
    const added = Math.min(quantity, GASOLINE_LIMIT - current);

    player.gasoline = current + added;

    return {
        success: true,
        item,
        amountAdded: added,
        message: `Fabricaste ${added} de ${item.name}.`
    };
}

// Fabricar un objeto durante el turno del jugador activo.
export function craftPlayerItem(gameState, itemName, slotIndex = null) {

    // Obtener al jugador cuyo turno está activo.
    const player = gameState.currentPlayer;

    if (!player) {
        return {
            success: false,
            message: "No hay un jugador activo."
        };
    }

    // Buscar el objeto en los datos de fabricación.
    const craftingItem = gameState.items.find(
        item => item.name === itemName
    );

    if (!craftingItem) {
        return {
            success: false,
            message: `No se encontró el objeto ${itemName}.`
        };
    }

    if (craftingItem.name === GASOLINE_ITEM) {
        return craftGasoline(player, craftingItem);
    }

    // Delegar toda la lógica de fabricación.
    // ID 116: la Munición (tipo 2) sale con unidades extra.
    const extra = craftingItem.type === 2 ? getAmmoCraftBonus(player) : 0;
    const result = craftItem(player, craftingItem, slotIndex, extra);

    return result;
}

// Picadora: pierdes Salud a cambio de recursos básicos.
export const GRINDER_RESOURCES = ["wood", "stone", "hide"];
export const GRINDER_AMOUNT = 5;
export const GRINDER_HEALTH_COST = 5;

export function useGrinder(gameState, resource) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (!GRINDER_RESOURCES.includes(resource)) {
        return { success: false, message: "Ese recurso no se puede obtener en la Picadora." };
    }

    // No puede matar a quien la usa.
    if (player.health <= GRINDER_HEALTH_COST) {
        return { success: false, message: `Necesitas más de 5 de Salud para usar la Picadora.` };
    }

    if ((player.resources[resource] ?? 0) > 0) {
        return { success: false, message: "Solo puedes pedir un recurso del que tengas 0." };
    }

    if (player.grinderUsed) {
        return { success: false, message: "Ya usaste la Picadora en esta partida." };
    }

    const { amountAdded } = addResource(player, resource, GRINDER_AMOUNT);

    if (!amountAdded) {
        return { success: false, message: "Ya tienes el máximo de ese recurso." };
    }

    player.health -= GRINDER_HEALTH_COST;

    player.grinderUsed = true;

    return {
        success: true,
        resource,
        amountAdded,
        healthLost: GRINDER_HEALTH_COST,
        message: `Perdiste ${GRINDER_HEALTH_COST} de Salud y obtuviste ${amountAdded}.`
    };
}

// Picadora: enviar una criatura propia del tablero al Cementerio (una vez por turno).
// No es la habilidad 12: no activa ninguna habilidad ni gasta player.sacrificeUsed.
export function sacrificeToGrinder(gameState, targetRef) {

    const player = gameState.currentPlayer;

    if (!player) {
        return { success: false, message: "No hay un jugador activo." };
    }

    if (player.grinderSacrificeUsed) {
        return { success: false, message: "Ya sacrificaste una criatura en la Picadora este turno." };
    }

    const zone = targetRef?.zone;
    const slot = targetRef?.slot;

    if (!["battlefield", "productionZone"].includes(zone) || !Number.isInteger(slot)) {
        return { success: false, message: "El espacio seleccionado no es válido." };
    }

    const target = player[zone][slot];

    if (!target || Number(target.health) <= 0) {
        return { success: false, message: "No hay ninguna criatura en ese espacio." };
    }

    player[zone][slot] = null;
    player.grinderSacrificeUsed = true;

    const abilityEvents = sendToGraveyard(player, target, gameState, slot);

    resolveSuccessions(gameState, abilityEvents);

    return {
        success: true,
        target,
        zone,
        abilityEvents,
        message: `${target.name} fue enviado al Cementerio.`
    };
}

function sendToGraveyard(player, card, gameState = null, slot = null) {

    // ID 125: vuelve a sus estadísticas base originales (no las copiadas).
    if (card.originalBase) {
        card.baseAttack = card.originalBase.attack;
        card.baseHealth = card.originalBase.health;
        card.originalBase = null;
    }

    // Vuelve a sus valores normales al salir del tablero.
    if (card.baseAttack != null) {
        card.attack = card.baseAttack;
        card.health = card.baseHealth;
    }

    card.bonuses = null;
    card.deathPrevented = false;
    card.forcedOut = false;
    card.copyUsed = false;
    card.forcedOut = false;
    card.productionTicks = 0;
    card.productionBonus = null;
    card.armorTarget = null;
    card.transformed = false;
    card.allySummonUsed = false;
    card.healthSeen = undefined;
    card.allyHealUses = 0;
    clearStatuses(card);
    clearCounters(card);

    // La carta devorada hace relevo: se encola para entrar en el lugar de su devoradora.
    if (card.devoured) {
        (player.successions ??= []).push({
            card: card.devoured,
            zone: card.boardZone ?? "battlefield",
            slot
        });
        card.devoured = null;
    }

    // Las cartas invocadas desaparecen: no van al Cementerio ni dan carta extra
    if (!card.ghost) {
        player.graveyard.push(card);
        player.extraDraws = (player.extraDraws ?? 0) + 1;
    }

    // Su habilidad "al retirarse" es la de la forma con la que murió.
    const deathEvents = triggerAbilities(card, "onDeath", {
        owner: player,
        gameState,
        deathZone: card.boardZone ?? "battlefield",
        deathSlot: slot,
        summonCreature: gameState
            ? (name, summonSlot, zone) => summonCreature(gameState, player, name, summonSlot, zone)
            : null,
        summonTerrain: gameState
            ? terrainName => summonTerrain(gameState, player, terrainName, card)
            : null
    });

    // ID 107: las aliadas que reaccionan a que otra caiga (la carta ya salió del tablero).
    const allyEvents = gameState
        ? boardCreatures(player)
            .filter(ally => ally !== card && Number(ally.health) > 0)
            .flatMap(ally => triggerAbilities(ally, "onAllyDeath", {
                owner: player,
                gameState,
                fallen: card,
                deathZone: card.boardZone ?? "battlefield",
                deathSlot: slot,
                summonCreature: (name, summonSlot, zone) => summonCreature(gameState, player, name, summonSlot, zone)
            }))
            .map(event => ({ ...event, cause: event.cause ?? card }))
        : [];

    // Si copió una habilidad, la devuelve (después de su "al retirarse").
    if (card.originalAbility) {
        card.abilityID = card.originalAbility.abilityID;
        card.abilityText = card.originalAbility.abilityText;
        card.originalAbility = null;
    }

    // Hasta después de eso, vuelve a ser la carta original.
    if (card.originalForm) {
        applyForm(card, card.originalForm);
        card.originalForm = null;
    }

    return [
        ...deathEvents,
        ...allyEvents,
        ...refreshAuras(player, card)
    ];
}

// Daño que devuelve el jugador cuando una criatura enemiga le pega.
export function calculatePlayerDamage(player) {
    player.damage = 0;

    for (const item of player.toolbelt) {
        const damage = Number(item.damage) || 0;

        if (damage > 0) {
            player.damage += damage;
        }
    }

    return player.damage;
}