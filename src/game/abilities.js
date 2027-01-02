import { addResource, spendResources } from "./resources";
import { random } from "./random.js";
import { applyStatus, canAct, hasStatus, isImmuneTo } from "./statusEffects";
import { changeCounter, getCounter } from "./combatComplements.js";
import { readForm, applyForm } from "./creatures/baseCreature.js";
import { TERRAIN_EFFECTS } from "./utilities/utilityAbilities.js";

// EVENTO: aplica un estado alterado.
// params: {
//   status: "burn" | "poison" | "stun" | "freeze",
//   amount?: cantidad (solo quemadura/veneno),
//   target?: "self" | "other"   (por defecto "other": el golpeado o el agresor)
//   condition?: condición(es) necesarias (comparan a la portadora con "other")
//   chance?: probabilidad de 0 a 1 (por defecto 1)
//   guaranteed?: condición(es) con las que se ignora la probabilidad
//   bonus?: { condition, multiplier }   multiplica la cantidad si se cumple
// }
function statusTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { creature, gameState } = ctx;

            // El "otro": el golpeado (onHit) o el agresor (onHitBy).
            const other = ctx.attacker ?? ctx.victim;
            const target = params.target === "self" ? creature : other;

            // ID 106: el agresor ignora los estados que le aplican al golpear o derrotar.
            if (params.target !== "self" && ctx.attacker && target === ctx.attacker && ignoresDefenses(ctx.attacker)) {
                return null;
            }

            // Un jugador no tiene estados: solo criaturas.
            if (!target || target.battlefield) {
                return null;
            }

            const conditionCtx = { ...ctx, other };

            if (!conditionMet(params.condition, conditionCtx)) {
                return null;
            }

            const guaranteed = params.guaranteed !== undefined
                && conditionMet(params.guaranteed, conditionCtx);

            if (!guaranteed && random() >= (params.chance ?? 1)) {
                return null;
            }

            let amount = params.amount ?? 1;

            if (params.bonus && conditionMet(params.bonus.condition, conditionCtx)) {
                amount *= params.bonus.multiplier;
            }

            // ID 8: la cantidad es la de OTRAS copias de la portadora en el tablero
            // (x amount). Solo, no aplica nada.
            if (params.perCopy) {

                const name = params.copyName ?? creature.name;

                const copies = [...ctx.owner.battlefield, ...ctx.owner.productionZone]
                    .filter(card => card && card !== creature && card.name === name && Number(card.health) > 0)
                    .length;

                if (copies === 0) {
                    return null;
                }

                amount = (params.amount ?? 1) * copies;
            }

            // ID 66: las aliadas de esta criatura aplican +X Veneno (plano, tras el multiplicador).
            if (params.status === "poison") {
                amount += alliedPoisonBonus(ctx.owner, creature);
            }

            const targetOwner = gameState?.players.find(player =>
                player.battlefield.includes(target) || player.productionZone.includes(target)
            ) ?? null;

            // Fuera del tablero (por ejemplo, ya en el Cementerio) no recibe estados.
            if (!targetOwner) {
                return null;
            }

            const event = applyStatus(target, params.status, amount, {
                owner: targetOwner,
                source: creature,
                duringCombat: Boolean(gameState?.inCombat),
                immune: isStatusBlocked(targetOwner, target, params.status)
            });

            return event ? { ...event, trigger } : null;
        }
    };
}

// PASIVA: mientras la portadora esté en la zona indicada, todo su equipo es inmune.
// params: { zone, statuses: ["burn", "freeze"] }
function statusImmunityTemplate() {
    return {
        trigger: null,

        grantsStatusImmunity({ creature, status }, params) {
            return creature.boardZone === params.zone && params.statuses.includes(status);
        }
    };
}

// ¿Alguna criatura del tablero de "owner" protege a su equipo de este estado?
export function teamImmuneTo(owner, status) {

    if (!owner) {
        return false;
    }

    return [...owner.battlefield, ...owner.productionZone].filter(Boolean).some(card =>
        (CREATURE_ABILITIES[card.abilityID] ?? []).some(ability =>
            TEMPLATES[ability.template]?.grantsStatusImmunity?.(
                { creature: card, owner, status },
                ability.params
            )
        )
    );
}

// ¿Esta criatura está protegida de este estado? Por una aliada (ID 67),
// por sus propias habilidades o por el Terreno activo.
export function isStatusBlocked(owner, creature, status) {

    if (teamImmuneTo(owner, status)) {
        return true;
    }

    return abilitiesOf(creature, owner).some(ability =>
        TEMPLATES[ability.template]?.grantsCreatureStatusImmunity?.(
            { creature, owner, status },
            ability.params
        )
    );
}

// PASIVA: el daño sobrante de esta criatura, al ser derrotada, no pasa a la carta de detrás.
function blockOverkillTemplate() {
    return { trigger: null, modifyBlockOverkill: () => 1 };
}

// Entrega una lista de recursos respetando los límites.
// Devuelve solo lo que de verdad se añadió.
export function grantResources(owner, list) {

    const gains = [];

    for (const { resource, amount } of list) {

        if (!resource || !amount) {
            continue;
        }

        const { amountAdded } = addResource(owner, resource, amount);

        if (amountAdded > 0) {
            gains.push({ resource, amount: amountAdded });
        }
    }

    return gains;
}

// Plantilla "produce recursos" para cualquier momento (trigger).
function productionTemplate(trigger) {
    return {
        trigger,

        run({ owner, creature, victim }, params) {

            const gains = grantResources(owner, [
                { resource: params.resource, amount: params.amount },
                { resource: params.secondResource, amount: params.secondAmount }
            ]);

            // Nada que mostrar si todo estaba al máximo.
            if (gains.length === 0) {
                return null;
            }

            return {
                type: "production",
                trigger,
                playerId: owner.id,
                creature,   // quién tiene la habilidad
                victim,     // a quién golpeó o derrotó
                gains       // [{ resource, amount }, ...]
            };
        }
    };
}

// Plantilla PASIVA: no tiene trigger, se consulta al calcular el ataque.
// "+X Ataque por cada copia de esta criatura en el Campo de Batalla."
function attackPerCopyTemplate() {
    return {
        trigger: null,

        // Devuelve cuánto Ataque extra aporta la habilidad.
        modifyAttack({ owner, creature }, params) {

            // Por defecto cuenta copias de la propia criatura.
            const name = params.name ?? creature.name;

            const copies = owner.battlefield.filter(
                card => card && card.name === name
            ).length;

            return copies * params.bonus;
        }
    };
}

// PASIVA: "+X de una estadística por cada ronda en una zona".
// params: { stat: "attack" | "production", zone, amount }
function growthPerRoundTemplate() {

    // Fabrica el gancho de una estadística concreta.
    const bonusFor = (stat) => ({ creature }, params) => {

        if (params.stat !== stat || creature.boardZone !== params.zone) {
            return 0;
        }

        return (creature.roundsInZone ?? 0) * params.amount;
    };

    return {
        trigger: null,
        modifyAttack: bonusFor("attack"),
        modifyProduction: bonusFor("production"),
    };
}

// EVENTO: al final de cada ronda cambia la Salud actual de la criatura.
// params: { zone: "battlefield" | "productionZone" | "any", amount }
function healthPerRoundTemplate() {
    return {
        trigger: "onRoundEnd",

        run({ owner, creature }, params) {

            if (params.zone !== "any" && creature.boardZone !== params.zone) {
                return null;
            }

            // Sangrado: la Salud por ronda solo se bloquea si es positiva.
            if (params.amount > 0 && healthBlocked(creature)) {
                return null;
            }

            creature.health = Number(creature.health) + params.amount;

            return {
                type: "health",
                trigger: "onRoundEnd",
                playerId: owner.id,
                creature,
                amount: params.amount
            };
        }
    };
}

// CONDICIONES reutilizables. Cada una recibe el ctx del golpe:
//   creature = quien tiene la habilidad, other = la criatura del otro lado.
// Si el golpe es contra/desde un jugador, other es null y casi todas dan false.
const CONDITIONS = {
    lowerRarity:      ({ creature, other }) => other != null && other.rarity < creature.rarity,
    higherRarity:      ({ creature, other }) => other != null && other.rarity > creature.rarity,
    sameRarity:       ({ creature, other }) => other != null && other.rarity === creature.rarity,
    isCommon:    ({ other }) => other != null && other.rarity === 0,
    isUncommon:  ({ other }) => other != null && other.rarity === 1,
    isRare:      ({ other }) => other != null && other.rarity === 2,
    isEpic:      ({ other }) => other != null && other.rarity === 3,
    isLegendary: ({ other }) => other != null && other.rarity === 4,
    isTerrestrial:        ({ other }) => other != null && other.type === "Terrestre",
    isAerial:        ({ other }) => other != null && other.type === "Aéreo",
    isAquatic:        ({ other }) => other != null && other.type === "Acuático",
    isHerbivore:      ({ other }) => other != null && other.diet === 0,
    isCarnivore:      ({ other }) => other != null && other.diet === 1,
    isOmnivore:      ({ other }) => other != null && other.diet === 2,
    isOvivorous:      ({ other }) => other != null && other.diet === 3,
    isDesert:      ({ other }) => other != null && other.habitat === "Desierto",
    isBeach:      ({ other }) => other != null && other.habitat === "Playa",
    isRedwood:      ({ other }) => other != null && other.habitat === "Secuoyas",
    isMountain:      ({ other }) => other != null && other.habitat === "Montaña",
    isOcean:      ({ other }) => other != null && other.habitat === "Océano",
    isSwamp:      ({ other }) => other != null && other.habitat === "Pantano",
    isPlains:      ({ other }) => other != null && other.habitat === "Pradera",
    isTundra:      ({ other }) => other != null && other.habitat === "Tundra",
    isGlaciar:      ({ other }) => other != null && other.habitat === "Glaciar",
    isJungle:      ({ other }) => other != null && other.habitat === "Jungla",
    isRiver:      ({ other }) => other != null && other.habitat === "Río",
    isAmphibian: ({ other }) => other != null && other.family === "Anfibio",
    isInvertebrate: ({ other }) => other != null && other.family === "Invertebrado",
    isDinosaur: ({ other }) => other != null && other.family === "Dinosaurio",
    isReptile: ({ other }) => other != null && other.family === "Reptil",
    isFish: ({ other }) => other != null && other.family === "Pez",
    isSynapsid: ({ other }) => other != null && other.family === "Sinápsido",
    isMammal: ({ other }) => other != null && other.family === "Mamífero",
    isBird: ({ other }) => other != null && other.family === "Ave",
    inProductionZone: ({ creature }) => creature.boardZone === "productionZone",
    inBattlefield: ({ creature }) => creature.boardZone === "battlefield",
    willAttack: ({ creature, engaged }) => engaged?.willAttack.has(creature) ?? false,
    willBeHit:  ({ creature, engaged }) => engaged?.willBeHit.has(creature) ?? false,
    willFight:  ({ creature, engaged }) =>
        Boolean(engaged && (engaged.willAttack.has(creature) || engaged.willBeHit.has(creature))),
    oddRound: ({ gameState }) => ((gameState?.roundNumber ?? 0) % 2) === 0,   // "Ronda N" impar
    evenRound: ({ gameState }) => ((gameState?.roundNumber ?? 0) % 2) === 1,   // "Ronda N" par
    terrainActive: ({ owner }) => owner?.terrain != null,
    // ID 119: la portadora le quitó la Armadura a este mismo objetivo antes de atacar.
    armorConverted: ({ creature, other }) => creature.armorTarget != null && creature.armorTarget === other,
};

// Sin condición (undefined) siempre se cumple. Un "!" al inicio la niega ("!isInvertebrate").
const conditionMet = (names, ctx) =>
    [].concat(names ?? []).every(raw => {

        const negate = raw.startsWith("!");
        const check = CONDITIONS[negate ? raw.slice(1) : raw];

        if (!check) {
            console.warn(`Condición desconocida: ${raw}`);
            return false;
        }

        return negate ? !check(ctx) : Boolean(check(ctx));
    });

// Condición evaluada sobre la propia criatura afectada (Terrenos).
const carrierMet = (condition, ctx) =>
    conditionMet(condition, { ...ctx, other: ctx.creature });

// PASIVA: "+X% de daño infligido" (opcionalmente con condición).
// params: { percent, condition? }
function damageDealtTemplate() {
    return {
        trigger: null,
        modifyDamageDealt(ctx, params) {
            return conditionMet(params.condition, ctx) ? params.percent : 0;
        }
    };
}

// PASIVA: "-X% de daño recibido" (opcionalmente con condición).
// params: { percent, condition? }
function damageTakenTemplate() {
    return {
        trigger: null,
        modifyDamageTaken(ctx, params) {
            return conditionMet(params.condition, ctx) ? params.percent : 0;
        }
    };
}

// PASIVA: reduce un monto fijo el daño que reciben las ALIADAS
// mientras esta criatura esté en la zona indicada.
// params: { zone, amount }
function allyFlatReductionTemplate() {
    return {
        trigger: null,
        modifyAllyDamageFlat({ creature }, params) {
            return creature.boardZone === params.zone ? params.amount : 0;
        }
    };
}

// PASIVA: "+X de una estadística por cada copia de esta criatura".
// params: { attack?, health?, scope?: "battlefield" | "board", name? }
function perCopyTemplate() {

    const countCopies = (owner, name, scope) => {
        const cards = scope === "board"
            ? [...owner.battlefield, ...owner.productionZone]
            : owner.battlefield;

        return cards.filter(card => card && card.name === name).length;
    };

    const bonusFor = (stat) => ({ owner, creature }, params) => {

        const amount = params[stat] ?? 0;

        if (!amount) {
            return 0;
        }

        const name = params.name ?? creature.name;

        return countCopies(owner, name, params.scope ?? "battlefield") * amount;
    };

    return {
        trigger: null,
        modifyAttack: bonusFor("attack"),
        modifyHealth: bonusFor("health"),
    };
}

// Registro de bonos de una criatura, separado por origen.
//   permanent: mejoras que se quedan en la carta (copyBoostOnEnter)
//   aura:      mejoras que dependen de otra criatura (allyAura)
// Para un tipo nuevo de bono, añade aquí otro cubo.
export function getBonuses(creature) {

    creature.bonuses ??= {
        permanent: { attack: 0, health: 0 },
        aura:      { attack: 0, health: 0 }
    };

    creature.bonuses.temporary ??= { attack: 0, health: 0 };

    return creature.bonuses;
}

// Ataque extra que dura solo el combate actual.
export const getTemporaryAttack = (creature) =>
    creature.bonuses?.temporary?.attack ?? 0;

// Al terminar el combate, las mejoras temporales se van.
export function clearTemporaryBonuses(creature) {
    if (creature.bonuses?.temporary) {
        creature.bonuses.temporary = { attack: 0, health: 0 };
    }
}

// Al terminar el combate, las mejoras temporales se van.
// Devuelve los cambios aplicados (o null si no había nada).
export function expireTemporaryBonuses(creature) {

    const temporary = creature.bonuses?.temporary;

    if (!temporary || (!temporary.attack && !temporary.health)) {
        return null;
    }

    const changes = {};

    if (temporary.attack) {
        changes.attack = -temporary.attack;
    }

    if (temporary.health) {

        const before = Number(creature.health);
        const floor = healthFloor(creature, getBonuses(creature).aura.health);

        // Si ya estaba en el piso (o por debajo), no cambia.
        const after = before <= floor
            ? before
            : Math.max(before - temporary.health, floor);

        creature.health = after;

        if (after !== before) {
            changes.health = after - before;
        }
    }

    creature.bonuses.temporary = { attack: 0, health: 0 };

    return Object.keys(changes).length > 0 ? changes : null;
}

// Salud máxima que puede conservar una criatura cuando pierde bonos de aura:
// su base + las mejoras permanentes + lo que le siga dando el aura.
function healthCap(creature, auraHealth) {
    return (creature.baseHealth ?? Number(creature.health))
        + getBonuses(creature).permanent.health
        + auraHealth;
}

// Salud mínima a la que puede bajar una criatura al perder bonos de aura:
// su base + las mejoras permanentes + lo que le siga dando el aura.
function healthFloor(creature, auraHealth) {
    return (creature.baseHealth ?? Number(creature.health))
        + getBonuses(creature).permanent.health
        + auraHealth;
}

// EVENTO: al entrar una criatura al tablero, TODAS las copias de su nombre
// (las que ya estaban y la nueva) ganan estadísticas guardadas en la carta.
// params: { attack?, health?, name? }
function copyBoostOnEnterTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ owner, creature }, params) {

            const name = params.name ?? creature.name;

            // Copias que ya estaban (en cualquier zona del tablero).
            const others = [...owner.battlefield, ...owner.productionZone]
                .filter(card => card && card !== creature && card.name === name);

            if (others.length === 0) {
                return null;
            }

            const events = [];

            // Sube las estadísticas de una carta "times" veces el bono.
            const boost = (target, times) => {

                const changes = {};
                const bleeding = healthBlocked(target);

                for (const stat of ["attack", "health"]) {

                    const amount = (params[stat] ?? 0) * times;

                    if (!amount || (stat === "health" && bleeding)) {
                        continue;
                    }

                    target[stat] = Number(target[stat]) + amount;
                    getBonuses(target).permanent[stat] += amount;
                    changes[stat] = amount;
                }

                if (Object.keys(changes).length > 0) {
                    events.push({
                        type: "stats",
                        trigger: "onEnterBoard",
                        playerId: owner.id,
                        creature: target,
                        changes
                    });
                }

                // Contadores (Adrenalina): params.counters = { adrenaline: 4 }, también por copia.
                for (const [counter, perCopy] of Object.entries(params.counters ?? {})) {
                    events.push(
                        ...(changeCounterWithReactions(owner, target, counter, perCopy * times, creature, "onEnterBoard") ?? [])
                    );
                }
            };

            others.forEach(card => boost(card, 1));   // cada copia previa: +1
            boost(creature, others.length);           // la nueva: +1 por copia previa

            return events;   // varias criaturas cambian, así que devuelve una lista
        }
    };
}

// AURA: mientras esta criatura esté en la zona indicada, las aliadas
// cuyo nombre esté en "targets" reciben el bono.
// params: { zone, targets: [nombres], attack?, health? }
function allyAuraTemplate() {
    return {
        trigger: null,

        // ¿Cuánto aporta esta criatura (creature) a la aliada "target"?
        aura({ creature, target }, params) {

            // Nunca se mejora a sí misma con su propia aura.
            if (target === creature) {
                return null;
            }

            // La zona ahora es opcional: sin "zone", el aura vale en todo el tablero.
            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            // "allies": todas las aliadas. Una lista: solo las de esos nombres.
            if (params.targets !== "allies" && !params.targets.includes(target.name)) {
                return null;
            }

            // Filtros opcionales: tipo de criatura y nombres excluidos (ID 72).
            if (params.targetType && target.type !== params.targetType) {
                return null;
            }

            if (params.excludeNames?.includes(target.name)) {
                return null;
            }

            // Nombre que contiene este texto, sin importar mayúsculas (ID 58).
            if (
                params.nameContains &&
                !target.name.toLowerCase().includes(params.nameContains.toLowerCase())
            ) {
                return null;
            }

            return { attack: params.attack ?? 0, health: params.health ?? 0 };
        }
    };
}

// AURA PROPIA: la portadora recibe el bono mientras esté en la zona indicada
// y haya otra criatura con el nombre "partner" en esa misma zona (ID 26).
// params: { zone, partner, attack?, health? }
function partnerAuraTemplate() {
    return {
        trigger: null,

        aura({ creature, target, owner }, params) {

            // Solo se aplica a sí misma.
            if (target !== creature || creature.boardZone !== params.zone) {
                return null;
            }

            const zoneCards = params.zone === "battlefield"
                ? owner.battlefield
                : owner.productionZone;

            const hasPartner = zoneCards.some(card =>
                card &&
                card !== creature &&
                card.name === params.partner &&
                Number(card.health) > 0
            );

            return hasPartner
                ? { attack: params.attack ?? 0, health: params.health ?? 0 }
                : null;
        }
    };
}

// Aplica estadísticas a una carta.
// temporary: solo dura el combate (por ahora únicamente Ataque).
// Aplica estadísticas a una carta. temporary: solo dura el combate.
export function boostCreature(target, stats, temporary = false) {

    const changes = {};

    for (const stat of ["attack", "health"]) {

        const amount = stats[stat] ?? 0;

        if (!amount) {
            continue;
        }

        // Sangrado: no puede aumentar su Salud (permanente ni temporal).
        if (stat === "health" && amount > 0 && healthBlocked(target)) {
            continue;
        }

        if (temporary) {

            getBonuses(target).temporary[stat] += amount;

            // El Ataque temporal lo suma effectiveAttack; la Salud sí se guarda
            // en la carta para que pueda absorber daño.
            if (stat === "health") {
                target.health = Number(target.health) + amount;
            }

        } else {

            target[stat] = Number(target[stat]) + amount;
            getBonuses(target).permanent[stat] += amount;
        }

        changes[stat] = amount;
    }

    return changes;
}

// EVENTO: (opcionalmente paga un costo y) mejora estadísticas.
// params: {
//   cost?: { recurso: cantidad },
//   stats: { attack?, health? },
//   temporary?: true,
//   targets: "self" | "allies",
//   targetZone?, includeSelf?, targetDiet?   (solo con "allies")
//   zone?: zona en la que debe estar la criatura
//   condition?: nombre o lista de nombres de condiciones
// }
function costBoostTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { owner, creature, victim } = ctx;

            if (Number(creature.health) <= 0) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, { ...ctx, other: ctx.other ?? ctx.victim })) {
                return null;
            }

            const board = [...owner.battlefield, ...owner.productionZone].filter(Boolean);

            // "survives": la portadora debe seguir en el tablero (por ejemplo, al derrotar).
            if (params.survives && !board.includes(creature)) {
                return null;
            }

            const targets = params.targets === "allies"
                ? board.filter(card =>
                    (params.includeSelf || card !== creature) &&
                    Number(card.health) > 0 &&
                    (!params.targetZone || params.targetZone === "any" || card.boardZone === params.targetZone) &&
                    (params.targetDiet === undefined || card.diet === params.targetDiet) &&
                    (params.targetType === undefined || card.type === params.targetType) &&
                    (params.targetFamily === undefined || card.family === params.targetFamily)
                )
                : [creature];

            if (targets.length === 0) {
                return null;
            }

            // Sin recursos suficientes no se activa ni se gasta nada.
            if (params.cost && !spendResources(owner, params.cost)) {
                return null;
            }

            const events = params.cost
                ? [{
                    type: "spend",
                    trigger,
                    playerId: owner.id,
                    creature,
                    source: creature,
                    victim,
                    spent: Object.entries(params.cost).map(([resource, amount]) => ({ resource, amount }))
                }]
                : [];

            for (const target of targets) {

                const changes = boostCreature(target, params.stats ?? {}, params.temporary);

                if (Object.keys(changes).length > 0) {

                    events.push({
                        type: "stats",
                        trigger,
                        playerId: owner.id,
                        creature: target,
                        source: creature,
                        victim,
                        temporary: Boolean(params.temporary),
                        changes
                    });
                }

                // Contadores (Adrenalina): params.counters = { adrenaline: 4 }
                for (const [counter, amount] of Object.entries(params.counters ?? {})) {
                    events.push(...(changeCounterWithReactions(owner, target, counter, amount, creature, trigger) ?? []));
                }
            }

            // Las aliadas pueden reaccionar al gasto de recursos.
            if (params.cost) {

                for (const ally of board) {

                    if (ally === creature) {
                        continue;
                    }

                    const reactions = triggerAbilities(ally, "onAllySpend", {
                        owner,
                        spender: creature,
                        spent: params.cost
                    });

                    events.push(...reactions.map(event => ({ ...event, trigger, source: creature })));
                }
            }

            return events;
        }
    };
}

// EVENTO: la portadora gana (amount > 0) o pierde (amount < 0) un contador.
// params: { counter, amount, zone?, condition? }
function counterSelfTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { owner, creature } = ctx;

            if (Number(creature.health) <= 0) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            // const event = changeCounter(creature, params.counter, params.amount ?? 1, {
            //     owner,
            //     source: creature
            // });

            return changeCounterWithReactions(owner, creature, params.counter, params.amount ?? 1, creature, trigger);
        }
    };
}

// EVENTO (ID 45): al entrar al tablero gana un contador por cada aliada que ya está
// en el tablero (Campo de Batalla y Zona de Producción; ella misma no cuenta).
// params: { counter, perAlly }
function counterPerAllyOnEnterTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const allies = [...owner.battlefield, ...owner.productionZone]
                .filter(card => card && card !== creature && Number(card.health) > 0)
                .length;

            if (allies === 0) {
                return null;
            }

            // const event = changeCounter(creature, params.counter, allies * params.perAlly, {
            //     owner,
            //     source: creature
            // });

            return changeCounterWithReactions(owner, creature, params.counter, allies * params.perAlly, creature, "onEnterBoard");
        }
    };
}

// EVENTO (ID 95 y 113): sube contadores de la aliada que está en el Campo de Batalla,
// en el mismo carril que la portadora.
// params: { counter, amount } o { counters: { adrenaline: 2, armor: 1 } }, zone?
function counterOnLaneAllyTemplate(trigger) {
    return {
        trigger,

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            const lane = laneOf(owner, creature);
            const ally = lane === -1 ? null : owner.battlefield[lane];

            if (!ally || ally === creature || Number(ally.health) <= 0) {
                return null;
            }

            const list = params.counters ?? { [params.counter]: params.amount ?? 1 };
            const events = [];

            for (const [counter, amount] of Object.entries(list)) {
                events.push(...(changeCounterWithReactions(owner, ally, counter, amount, creature, trigger) ?? []));
            }

            return events.length > 0 ? events : null;
        }
    };
}

// MARCA (ID 115): habilidad activa. La lógica vive en useActiveAbility (setupGame.js).
function transformIntoBoardTemplate() {
    return { trigger: null };
}

// PASIVA (ID 116): +X a la cantidad de Munición que fabrica su dueño.
// params: { amount }
function ammoCraftBonusTemplate() {
    return { trigger: null, modifyAmmoCraft: (ctx, params) => params.amount };
}

// Cambia un contador y deja que las aliadas reaccionen si fue una ganancia (ID 99).
// Devuelve la lista de eventos (el del contador y las reacciones) o null si no cambió nada.
// Toda habilidad o utilidad que dé adrenalina debe pasar por aquí.
export function changeCounterWithReactions(owner, target, counter, amount, source, trigger) {

    const event = changeCounter(target, counter, amount, { owner, source });

    if (!event) {
        return null;
    }

    const events = [{ ...event, trigger }];

    if (event.amount > 0) {

        for (const ally of [...owner.battlefield, ...owner.productionZone]) {

            if (!ally || ally === target || Number(ally.health) <= 0) {
                continue;
            }

            const reactions = triggerAbilities(ally, "onAllyCounterGain", {
                owner,
                gainer: target,
                counter,
                amount: event.amount
            });

            // reaction/cause: la interfaz las muestra junto con quien ganó el contador.
            events.push(...reactions.map(reaction => ({
                ...reaction,
                trigger,
                source,
                reaction: true,
                cause: target
            })));
        }
    }

    return events;
}

// EVENTO (ID 98): antes de atacar, gasta un contador para aplicar un estado a la criatura
// que va a atacar. Sin contador suficiente, sin objetivo, con el objetivo inmune o con el
// estado ya aplicado (aturdimiento/congelación), no se activa ni se gasta nada.
// params: { status, counter, cost, zone?, condition? }   ctx.targetOf: lo pone setupGame.js
function statusForCounterBeforeAttackTemplate() {
    return {
        trigger: "onBeforeAttack",

        run(ctx, params) {

            const { gameState, owner, creature, targetOf } = ctx;

            // Aturdida o congelada no ataca, así que tampoco usa la habilidad.
            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            if (getCounter(creature, params.counter) < params.cost) {
                return null;
            }

            // A quién va a atacar según el simulacro (null si va contra el jugador).
            const target = targetOf?.(creature) ?? null;

            if (!target || Number(target.health) <= 0) {
                return null;
            }

            const targetOwner = findOwner(gameState, target);

            if (!targetOwner) {
                return null;
            }

            const status = params.status ?? "stun";
            const alreadyDisabled = (status === "stun" || status === "freeze") && hasStatus(target, status);

            if (alreadyDisabled || isImmuneTo(target, status) || isStatusBlocked(targetOwner, target, status)) {
                return null;
            }

            const spent = changeCounter(creature, params.counter, -params.cost, { owner, source: creature });
            const applied = applyStatus(target, status, 1, {
                owner: targetOwner,
                source: creature,
                duringCombat: false
            });

            return [spent, applied]
                .filter(Boolean)
                .map(event => ({ ...event, trigger: "onBeforeAttack" }));
        }
    };
}

// REACCIÓN (ID 31): cada vez que una criatura RIVAL recibe daño de Sangrado, la portadora se mejora.
// params: { stats?: { attack?, health? }, counters?: { armor: 1 } }
function boostOnRivalBleedTemplate() {
    return {
        trigger: "onRivalBleedTick",

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const events = [];
            const changes = boostCreature(creature, params.stats ?? {});

            if (Object.keys(changes).length > 0) {
                events.push({ type: "stats", trigger: "onRivalBleedTick", playerId: owner.id, creature, changes });
            }

            for (const [counter, amount] of Object.entries(params.counters ?? {})) {
                events.push(
                    ...(changeCounterWithReactions(owner, creature, counter, amount, creature, "onRivalBleedTick") ?? [])
                );
            }

            return events.length > 0 ? events : null;
        }
    };
}

// EVENTO (ID 41): restablece un contador hasta "amount" (sube lo que le falte; no acumula).
// params: { counter, amount, zone? }
function counterFloorTemplate(trigger) {
    return {
        trigger,

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            const missing = params.amount - getCounter(creature, params.counter);

            if (missing <= 0) {
                return null;
            }

            return changeCounterWithReactions(owner, creature, params.counter, missing, creature, trigger);
        }
    };
}

// EVENTO (ID 98): antes de atacar, gasta un contador de la portadora para dar otro a su
// compañero de carril (la carta de la otra zona). Sin contador suficiente o sin compañero
// vivo, no se activa ni se gasta nada. Sirve en cualquier zona.
// params: { spend: { counter, amount }, grant: { counter, amount }, condition? }
function spendCounterForLanePartnerTemplate() {
    return {
        trigger: "onBeforeAttack",

        run(ctx, params) {

            const { owner, creature } = ctx;

            // Aturdida o congelada no usa la habilidad.
            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            if (getCounter(creature, params.spend.counter) < params.spend.amount) {
                return null;
            }

            const inFront = owner.battlefield.indexOf(creature);
            const lane = inFront !== -1 ? inFront : owner.productionZone.indexOf(creature);

            if (lane === -1) {
                return null;
            }

            const partner = inFront !== -1 ? owner.productionZone[lane] : owner.battlefield[lane];

            if (!partner || Number(partner.health) <= 0) {
                return null;
            }

            const spent = changeCounter(creature, params.spend.counter, -params.spend.amount, { owner, source: creature });

            const granted = changeCounterWithReactions(
                owner, partner, params.grant.counter, params.grant.amount, creature, "onBeforeAttack"
            ) ?? [];

            return [spent, ...granted]
                .filter(Boolean)
                .map(event => ({ ...event, trigger: "onBeforeAttack" }));
        }
    };
}

// REACCIÓN (ID 99): cuando una aliada gana un contador, la portadora se mejora (permanente).
// params: { counter, stats: { attack?, health? } }
function boostOnAllyCounterGainTemplate() {
    return {
        trigger: "onAllyCounterGain",

        run({ owner, creature, gainer, counter }, params) {

            if (creature === gainer || Number(creature.health) <= 0 || counter !== params.counter) {
                return null;
            }

            const changes = boostCreature(creature, params.stats);

            if (Object.keys(changes).length === 0) {
                return null;
            }

            return { type: "stats", playerId: owner.id, creature, changes };
        }
    };
}

// EVENTO (ID 100): al golpear, gana un contador igual al daño infligido (como la ID 70,
// pero con contador). Cuenta solo la Salud que el objetivo perdió de verdad.
// params: { counter, percent? (por defecto 100) }
function counterFromDamageTemplate(trigger = "onHit") {
    return {
        trigger,

        run({ owner, creature, victim, damage, healthRemoved }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const dealt = Number(healthRemoved ?? damage) || 0;
            const amount = Math.floor(dealt * (params.percent ?? 100) / 100);

            if (!(amount > 0)) {
                return null;
            }

            const events = changeCounterWithReactions(owner, creature, params.counter, amount, creature, trigger);

            return events
                ? events.map(event => event.type === "counter" ? { ...event, victim } : event)
                : null;
        }
    };
}

// REACCIÓN (ID 102): cuando una aliada es invocada, esa aliada recibe una mejora permanente.
// params: { stats: { attack?, health? } }
function boostSummonedAllyTemplate() {
    return {
        trigger: "onAllySummoned",

        run({ owner, creature, summoned }, params) {

            if (
                Number(creature.health) <= 0 ||
                !summoned || summoned === creature || Number(summoned.health) <= 0
            ) {
                return null;
            }

            const changes = boostCreature(summoned, params.stats);

            if (Object.keys(changes).length === 0) {
                return null;
            }

            return { type: "stats", playerId: owner.id, creature: summoned, source: creature, changes };
        }
    };
}

// REACCIÓN: cuando una aliada gasta cierto recurso, la mejora.
// params: { resource, stats: { attack?, health? } }
function rewardAllySpendTemplate() {
    return {
        trigger: "onAllySpend",

        run({ owner, creature, spender, spent }, params) {

            // Excepto quien tiene la habilidad.
            if (creature === spender || Number(creature.health) <= 0) {
                return null;
            }

            if (!(spent[params.resource] > 0)) {
                return null;
            }

            const changes = boostCreature(spender, params.stats);

            if (Object.keys(changes).length === 0) {
                return null;
            }

            return {
                type: "stats",
                playerId: owner.id,
                creature: spender,
                changes
            };
        }
    };
}

// PASIVA: "Si es la criatura de mayor Rareza en el Campo de Batalla, +X Ataque."
// params: { attack, strict? }   strict: true = debe ser la única con esa Rareza
function rarityLeaderTemplate() {
    return {
        trigger: null,

        modifyAttack({ owner, creature }, params) {

            if (creature.boardZone !== "battlefield") {
                return 0;
            }

            const rivals = owner.battlefield.filter(card =>
                card && card !== creature && Number(card.health) > 0
            );

            const isLeader = rivals.every(card =>
                params.strict
                    ? card.rarity < creature.rarity
                    : card.rarity <= creature.rarity
            );

            return isLeader ? params.attack : 0;
        }
    };
}

// PASIVA: cuando la atacan, devuelve daño fijo al agresor.
// params: { amount }
function reflectDamageTemplate() {
    return {
        trigger: null,
        modifyReflectDamage: (ctx, params) => params.amount
    };
}

// EVENTO: evita que la criatura sea enviada al Cementerio (una sola vez).
// params: { health? }  Salud con la que se queda (por defecto 1).
function preventDeathTemplate() {
    return {
        trigger: "onWouldDie",

        run({ owner, creature }, params) {

            if (creature.deathPrevented) {
                return null;
            }

            creature.deathPrevented = true;
            creature.health = params.health ?? 1;

            return {
                type: "saved",
                trigger: "onWouldDie",
                playerId: owner.id,
                creature,
                health: creature.health
            };
        }
    };
}

export const BASIC_RESOURCES = ["wood", "stone", "hide", "metal", "polymer", "berry", "meat", "egg"];

// EVENTO: cada N rondas produce recursos extra al entregar la producción.
// params: { resource, amount, every }
function periodicProductionTemplate() {
    return {
        trigger: "onProduction",

        run({ owner, creature }, params) {

            // Contador propio de la carta (se reinicia al ir al Cementerio).
            creature.productionTicks = (creature.productionTicks ?? 0) + 1;

            if (creature.productionTicks % (params.every ?? 1) !== 0) {
                return null;
            }

            const gains = grantResources(owner, [
                { resource: params.resource, amount: params.amount }
            ]);

            if (gains.length === 0) {
                return null;
            }

            return { type: "production", trigger: "onProduction", playerId: owner.id, creature, gains };
        }
    };
}

// EVENTO: al golpear, roba recursos del más abundante del rival.
function stealResourceTemplate() {
    return {
        trigger: "onHit",

        run({ gameState, owner, creature, victim }, params) {

            const enemy = gameState.players.find(player => player !== owner);

            if (!enemy) {
                return null;
            }

            // El más abundante (en empate, el primero del orden).
            let top = null;

            for (const resource of BASIC_RESOURCES) {

                const amount = enemy.resources[resource] ?? 0;

                if (amount > 0 && (!top || amount > top.amount)) {
                    top = { resource, amount };
                }
            }

            if (!top) {
                return null;
            }

            // addResource respeta el límite: solo se quita al rival lo que cupo.
            const { amountAdded } = addResource(owner, top.resource, Math.min(params.amount, top.amount));

            if (!amountAdded) {
                return null;
            }

            enemy.resources[top.resource] -= amountAdded;

            return {
                type: "production",      // el escenario ya sabe mostrarlo
                trigger: "onHit",
                playerId: owner.id,
                creature,
                stolenFrom: enemy.id,
                victim,
                gains: [{ resource: top.resource, amount: amountAdded }]
            };
        }
    };
}

// EVENTO (ID 119): antes de atacar, quita toda la Armadura del objetivo y la convierte en Ataque
// de la portadora. Sin Armadura en el objetivo no hace nada. Guarda el objetivo en
// creature.armorTarget para que otras habilidades (el Sangrado al golpear) lo consulten.
// params: { temporary? (por defecto true) }
function armorToAttackTemplate() {
    return {
        trigger: "onBeforeAttack",

        run({ gameState, owner, creature, targetOf }, params) {

            creature.armorTarget = null;   // se reinicia en cada combate

            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            const target = targetOf?.(creature) ?? null;

            if (!target || Number(target.health) <= 0) {
                return null;
            }

            const armor = getCounter(target, "armor");
            const targetOwner = findOwner(gameState, target);

            if (!(armor > 0) || !targetOwner) {
                return null;
            }

            const removed = changeCounter(target, "armor", -armor, { owner: targetOwner, source: creature });

            if (!removed) {
                return null;
            }

            const temporary = params.temporary ?? true;
            const changes = boostCreature(creature, { attack: armor }, temporary);

            creature.armorTarget = target;

            return [
                { ...removed, trigger: "onBeforeAttack" },
                { type: "stats", trigger: "onBeforeAttack", playerId: owner.id, creature, source: creature, temporary, changes }
            ];
        }
    };
}

// EVENTO (ID 120): aumenta de forma permanente la producción de UN recurso al azar
// (de los 8, aunque la carta no lo produzca). Se activa antes de producir, así que cuenta en esa ronda.
// params: { amount? (por defecto 1) }
function randomProductionBoostTemplate(trigger) {
    return {
        trigger,

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const index = Math.floor(random() * BASIC_RESOURCES.length);
            const amount = params.amount ?? 1;

            creature.productionBonus ??= BASIC_RESOURCES.map(() => 0);
            creature.productionBonus[index] += amount;

            return {
                type: "production",
                trigger,
                playerId: owner.id,
                creature,
                gains: [{ resource: BASIC_RESOURCES[index], amount }]
            };
        }
    };
}

// PASIVA: ignora el Campo de Batalla enemigo al atacar.
function ignoreBattlefieldTemplate() {
    return { trigger: null, modifyIgnoreBattlefield: () => 1 };
}

// ACTIVA: el jugador la usa. La parte de "mandar al aliado al Cementerio" la hace
// sacrificeAlly() en setupGame.js; esta plantilla solo da la mejora a la portadora.
// params: { stats: { attack?, health? } }   ctx: { owner, target }
function sacrificeAllyTemplate() {
    return {
        trigger: "onActivate",

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const changes = boostCreature(creature, params.stats);

            if (Object.keys(changes).length === 0) {
                return null;
            }

            return { type: "stats", trigger: "onActivate", playerId: owner.id, creature, changes };
        }
    };
}

// Carril (índice) que ocupa una criatura en su zona, o -1 si no está en el tablero.
function laneOf(owner, creature) {

    const inBattlefield = owner.battlefield.indexOf(creature);

    return inBattlefield !== -1
        ? inBattlefield
        : owner.productionZone.indexOf(creature);
}

// Intercambia las dos criaturas de un carril: battlefield[lane] <-> productionZone[lane].
// "moved" evita que una criatura cambie de zona dos veces en la misma ronda.
function swapLane(player, lane, moved) {

    const front = player.battlefield[lane] ?? null;
    const back = player.productionZone[lane] ?? null;

    // Carril totalmente vacío: nada que intercambiar.
    if (!front && !back) {
        return null;
    }

    // Las que ya cambiaron de zona en esta ronda no se vuelven a mover.
    if ((front && moved.has(front)) || (back && moved.has(back))) {
        return null;
    }

    // Las que ya van a caer no se mueven.
    if ((front && Number(front.health) <= 0) || (back && Number(back.health) <= 0)) {
        return null;
    }

    player.battlefield[lane] = back;
    player.productionZone[lane] = front;

    // Solo las cartas que existen cambian de zona.
    if (back) {
        back.boardZone = "battlefield";
        back.roundsInZone = -1;   // -1: resolveRoundEndEffects les suma 1 al final de esta ronda
        moved.add(back);
    }

    if (front) {
        front.boardZone = "productionZone";
        front.roundsInZone = -1;
        moved.add(front);
    }

    // nowInProduction = la que ahora está en Producción (puede ser null);
    // nowInBattlefield = la que ahora está en Batalla (puede ser null).
    return { playerId: player.id, lane, nowInBattlefield: back, nowInProduction: front };
}

// EVENTO: al terminar la ronda, intercambia posiciones en su carril.
// params: { ally?: true, enemy?: true }
function laneSwapTemplate() {
    return {
        trigger: "onRoundEnd",

        run({ gameState, owner, creature, moved }, params) {

            const lane = laneOf(owner, creature);

            if (lane === -1 || Number(creature.health) <= 0) {
                return null;
            }

            const swaps = [];

            if (params.ally) {
                swaps.push(swapLane(owner, lane, moved));
            }

            if (params.enemy) {
                const enemy = gameState.players.find(player => player !== owner);

                // Mismo emparejamiento que el combate: 0 con 2, 1 con 1, 2 con 0.
                swaps.push(swapLane(enemy, 2 - lane, moved));
            }

            const done = swaps.filter(Boolean);

            if (done.length === 0) {
                return null;
            }

            const events = [{
                type: "swap",
                trigger: "onRoundEnd",
                playerId: owner.id,
                creature,
                swaps: done
            }];

            // Cambiaron de zona: las auras (Megaraptor, Shastasaurus) se recalculan.
            for (const playerId of new Set(done.map(swap => swap.playerId))) {
                const player = gameState.players.find(p => p.id === playerId);
                events.push(...refreshAuras(player, creature));
            }

            return events;
        }
    };
}

// ===== BLOQUE NUEVO: pegar en abilities.js (junto a las demás plantillas) =====

// Dueño de una criatura (o null si ya no está en el tablero).
function findOwner(gameState, creature) {
    return gameState?.players.find(player =>
        player.battlefield.includes(creature) || player.productionZone.includes(creature)
    ) ?? null;
}

// Cuánto Veneno extra aplican las aliadas de "owner" gracias a ID 66.
// La portadora de la propia habilidad no se beneficia (solo "las aliadas").
function alliedPoisonBonus(owner, source) {

    if (!owner) {
        return 0;
    }

    return [...owner.battlefield, ...owner.productionZone]
        .filter(card => card && card !== source && Number(card.health) > 0)
        .reduce((sum, card) => sum + sumPassiveHook(card, "modifyAlliedPoison", { owner }), 0);
}

// PASIVA (ID 66): mientras esté en el tablero, el Veneno que aplican sus aliadas sube.
// params: { amount }
function poisonBoostTemplate() {
    return {
        trigger: null,
        modifyAlliedPoison: (ctx, params) => params.amount
    };
}

// EVENTO (ID 69): al ser derrotada, reduce el Ataque de quien la derrotó (permanente).
// Nunca lo deja por debajo de "min" (1 por defecto).
// params: { amount, min? }
function attackDebuffOnKilledByTemplate() {
    return {
        trigger: "onKilledBy",

        run({ gameState, creature, attacker }, params) {

            const attackerOwner = findOwner(gameState, attacker);

            // Quien la derrotó ya no está en el tablero: nada que reducir.
            if (!attackerOwner) {
                return null;
            }

            const min = params.min ?? 1;

            const effective = Math.max(0,
                Number(attacker.attack)
                + getAttackBonus(attacker, { owner: attackerOwner })
                + getTemporaryAttack(attacker)
            );

            const reduction = Math.min(params.amount, effective - min);

            if (!(reduction > 0)) {
                return null;
            }

            attacker.attack = Number(attacker.attack) - reduction;
            getBonuses(attacker).permanent.attack -= reduction;

            return {
                type: "stats",
                trigger: "onKilledBy",
                playerId: attackerOwner.id,
                creature: attacker,
                source: creature,
                changes: { attack: -reduction }
            };
        }
    };
}

// EVENTO (ID 70): al golpear, gana Salud equivalente a un % del daño infligido.
// params: { percent }
function healthFromDamageTemplate() {
    return {
        trigger: "onHit",

        run({ owner, creature, victim, damage, healthRemoved }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const dealt = Number(healthRemoved ?? damage) || 0;
            const amount = Math.floor(dealt * params.percent / 100);

            if (!(amount > 0) || !(creature.health > 0)) {
                return null;
            }

            const changes = boostCreature(creature, { health: amount });

            if (Object.keys(changes).length === 0) {
                return null;   // Sangrado: no puede ganar Salud
            }

            return {
                type: "stats",
                trigger: "onHit",
                playerId: owner.id,
                creature,
                victim,
                changes
            };
        }
    };
}

function swapEnemyZonesTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ gameState, owner, creature }, params) {

            const enemy = gameState?.players.find(player => player !== owner);

            if (!enemy) {
                return null;
            }

            const swaps = [];

            for (let lane = 0; lane < 3; lane++) {

                const front = enemy.battlefield[lane] ?? null;
                const back = enemy.productionZone[lane] ?? null;

                if (!front && !back) {
                    continue;
                }

                if (params.requirePair && !(front && back)) {
                    continue;
                }

                enemy.battlefield[lane] = back;
                enemy.productionZone[lane] = front;

                if (back) {
                    back.boardZone = "battlefield";
                    back.roundsInZone = 0;
                }

                if (front) {
                    front.boardZone = "productionZone";
                    front.roundsInZone = 0;
                }

                swaps.push({ playerId: enemy.id, lane, nowInBattlefield: back, nowInProduction: front });
            }

            if (swaps.length === 0) {
                return null;
            }

            // Cambiaron de zona: las auras del rival se recalculan.
            return [
                { type: "swap", trigger: "onEnterBoard", playerId: owner.id, creature, swaps },
                ...refreshAuras(enemy, creature)
            ];
        }
    };
}

// EVENTO (ID 74): además de su producción, genera 1 recurso aleatorio de los 8.
// params: { amount? }
function randomProductionTemplate(trigger = "onProduction") {
    return {
        trigger,

        run({ owner, creature }, params) {

            const resource = BASIC_RESOURCES[Math.floor(random() * BASIC_RESOURCES.length)];

            const gains = grantResources(owner, [{ resource, amount: params.amount ?? 1 }]);

            if (gains.length === 0) {
                return null;
            }

            return { type: "production", trigger, playerId: owner.id, creature, gains };
        }
    };
}

// EVENTO (ID 92): (opcionalmente paga un costo y) invoca una criatura en el primer
// espacio vacío del Campo de Batalla (0-1-2). Solo invoca una por activación.
// params: { creature: "Nombre exacto en el CSV", cost?, zone?, condition? }
function summonCreatureTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { gameState, owner, creature, summonCreature } = ctx;

            if (!summonCreature || Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            if (!gameState?.creatures.some(card => card.name === params.creature)) {
                console.warn(`summon: no existe la criatura "${params.creature}" en el CSV.`);
                return null;
            }

            // Primer espacio vacío, de inicio a fin.
            let slot = -1;

            for (let i = 0; i < 3; i++) {
                if (!owner.battlefield[i]) {
                    slot = i;
                    break;
                }
            }

            if (slot === -1) {
                return null;
            }

            // Sin recursos suficientes no se activa ni se gasta nada.
            if (params.cost && !spendResources(owner, params.cost)) {
                return null;
            }

            const events = params.cost
                ? [{
                    type: "spend",
                    trigger,
                    playerId: owner.id,
                    creature,
                    source: creature,
                    spent: Object.entries(params.cost).map(([resource, amount]) => ({ resource, amount }))
                }]
                : [];

            events.push(
                ...summonCreature(params.creature, slot).map(event =>
                    event.type === "summon" ? { ...event, trigger, source: creature } : event
                )
            );

            return events;
        }
    };
}

// MARCA (ID 75): no hace nada por sí sola. setupGame.js (pickTurnReveal) busca
// criaturas con esta plantilla al comenzar el turno.
function revealOpponentCardTemplate() {
    return { trigger: null };
}

// EVENTO: aplica un estado a las cartas enemigas de su carril (el mismo emparejamiento
// que laneSwap: 0 con 2, 1 con 1, 2 con 0). Sirve para "al colocarse" y "al debilitarse".
// params: { status, amount? }
function statusOnLaneTemplate(trigger) {
    return {
        trigger,

        run({ gameState, owner, creature }, params) {

            // Al debilitarse ya no está en el tablero: se usa el carril donde estuvo.
            const onBoard = laneOf(owner, creature);
            const lane = onBoard !== -1 ? onBoard : (creature.lane ?? -1);
            const enemy = gameState?.players.find(player => player !== owner);

            if (lane === -1 || !enemy) {
                return null;
            }

            const events = [enemy.battlefield[2 - lane], enemy.productionZone[2 - lane]]
                .filter(Boolean)
                .map(target => applyStatus(target, params.status, params.amount ?? 1, {
                    owner: enemy,
                    source: creature,
                    immune: isStatusBlocked(enemy, target, params.status)
                }))
                .filter(Boolean)
                .map(event => ({ ...event, trigger }));

            return events.length > 0 ? events : null;
        }
    };
}

// EVENTO (ID 80): antes de atacar, aturde a una criatura enemiga al azar del Campo de Batalla.
// params: { status?, zone?, condition? }
function randomEnemyStatusBeforeAttackTemplate() {
    return {
        trigger: "onBeforeAttack",

        run(ctx, params) {

            const { gameState, owner, creature } = ctx;

            // Aturdida o congelada no ataca, así que tampoco usa la habilidad.
            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            const enemy = gameState?.players.find(player => player !== owner);

            const candidates = (enemy?.battlefield ?? []).filter(card =>
                card && Number(card.health) > 0
            );

            if (candidates.length === 0) {
                return null;
            }

            const target = candidates[Math.floor(random() * candidates.length)];
            const status = params.status ?? "stun";

            // Fuera de "duringCombat": dura solo este combate (aún no ha atacado).
            const event = applyStatus(target, status, 1, {
                owner: enemy,
                source: creature,
                duringCombat: false,
                immune: isStatusBlocked(enemy, target, status)
            });

            return event ? { ...event, trigger: "onBeforeAttack" } : null;
        }
    };
}

// Cambia la FORMA de una criatura conservando espacio, Ataque/Salud, base, bonos y estados.
// La primera vez guarda su forma original para devolverla al Cementerio.
export function transformCreature(creature, form) {

    creature.originalForm ??= readForm(creature);

    applyForm(creature, form);

    creature.productionTicks = 0;   // el contador era de la habilidad anterior
    creature.transformed = true;    // lo leen las habilidades "mientras está Transformado"
}

// Transforma a "target" (propia o ajena) y devuelve los eventos para la interfaz.
// Úsala desde cualquier habilidad futura.
export function transformWithEvents(gameState, target, form, trigger) {

    const targetOwner = findOwner(gameState, target);

    if (!targetOwner) {
        return [];
    }

    transformCreature(target, form);

    // "Al transformarse en esta carta" (ya con las habilidades de la forma nueva).
    const transformedEvents = triggerAbilities(target, "onTransformed", {
        gameState,
        owner: targetOwner
    }).map(event => ({ ...event, trigger: "transform", cause: target }));

    const auraEvents = refreshAuras(targetOwner, target)
        .map(event => ({ ...event, trigger: "transform", cause: target }));

    // ID 117: toda carta del tablero (de cualquier jugador) reacciona a la transformación.
    const reactionEvents = gameState.players.flatMap(player =>
        [...player.battlefield, ...player.productionZone]
            .filter(card => card && Number(card.health) > 0)
            .flatMap(card => triggerAbilities(card, "onAnyTransform", { gameState, owner: player, transformed: target }))
    ).map(event => ({ ...event, trigger: "transform", cause: target }));

    return [
        { type: "transform", trigger, playerId: targetOwner.id, creature: target, form },
        ...transformedEvents,
        ...auraEvents,
        ...reactionEvents
    ];
}

// EVENTO: la portadora se transforma en otra criatura.
// params: { into: "Nombre exacto en el CSV", condition? }
function transformTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { gameState, creature } = ctx;

            if (Number(creature.health) <= 0 || !conditionMet(params.condition, ctx)) {
                return null;
            }

            const form = gameState?.creatures.find(card => card.name === params.into);

            if (!form) {
                console.warn(`transform: no existe la criatura "${params.into}" en el CSV.`);
                return null;
            }

            return transformWithEvents(gameState, creature, form, trigger);
        }
    };
}

// EVENTO (ID 125): al entrar al tablero se transforma en la carta rival de su carril
// (Campo de Batalla, y si está vacío, Zona de Producción), copiando sus estadísticas base y
// permanentes (no las de aura) y sus contadores de Adrenalina y Armadura.
function transformIntoFrontTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ gameState, owner, creature }) {

            if (!gameState || Number(creature.health) <= 0) {
                return null;
            }

            const lane = laneOf(owner, creature);
            const enemy = gameState.players.find(player => player !== owner);

            if (lane === -1 || !enemy) {
                return null;
            }

            const front = [enemy.battlefield[2 - lane], enemy.productionZone[2 - lane]]
                .find(card => card && Number(card.health) > 0);

            if (!front) {
                return null;
            }

            const form = gameState.creatures.find(card => card.name === front.name);

            if (!form) {
                console.warn(`transform: no existe la criatura "${front.name}" en el CSV.`);
                return null;
            }

            const events = [];

            // Estadísticas base y permanentes de la carta de enfrente.
            // Se guarda lo original para devolverlo al Cementerio (sendToGraveyard).
            creature.originalBase ??= { attack: creature.baseAttack, health: creature.baseHealth };

            creature.baseAttack = front.baseAttack ?? Number(form.attack);
            creature.baseHealth = front.baseHealth ?? Number(form.health);

            const bonuses = getBonuses(creature);
            bonuses.permanent = { ...getBonuses(front).permanent };

            // El aura propia se conserva: refreshAuras la recalcula con la forma nueva.
            const attack = creature.baseAttack + bonuses.permanent.attack + bonuses.aura.attack;
            const health = creature.baseHealth + bonuses.permanent.health + bonuses.aura.health;

            const changes = {};

            if (attack !== Number(creature.attack)) {
                changes.attack = attack - Number(creature.attack);
            }

            if (health !== Number(creature.health)) {
                changes.health = health - Number(creature.health);
            }

            creature.attack = attack;
            creature.health = health;

            if (Object.keys(changes).length > 0) {
                events.push({ type: "stats", trigger: "transform", playerId: owner.id, creature, cause: creature, changes });
            }

            // Contadores: quedan iguales a los de la carta de enfrente.
            for (const counter of ["adrenaline", "armor"]) {

                const delta = getCounter(front, counter) - getCounter(creature, counter);

                if (delta !== 0) {
                    events.push(
                        ...(changeCounterWithReactions(owner, creature, counter, delta, creature, "transform") ?? [])
                            .map(event => ({ ...event, cause: creature }))
                    );
                }
            }

            // Las estadísticas ya están puestas: las mejoras por transformarse se suman encima.
            events.push(...transformWithEvents(gameState, creature, form, "onEnterBoard"));

            return events;
        }
    };
}

// EVENTO (ID 126): antes de atacar aplica un estado a las cartas "en diagonal" del Campo de
// Batalla rival (desde el centro: espacios 0 y 2; desde una esquina: el espacio 1) y a la
// aliada de su carril en la Zona de Producción. Respeta inmunidades.
// params: { status, amount?, condition? }
function statusDiagonalBeforeAttackTemplate() {
    return {
        trigger: "onBeforeAttack",

        run(ctx, params) {

            const { gameState, owner, creature } = ctx;

            if (Number(creature.health) <= 0 || !canAct(creature) || creature.boardZone !== "battlefield") {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            const slot = owner.battlefield.indexOf(creature);
            const enemy = gameState?.players.find(player => player !== owner);

            if (slot === -1 || !enemy) {
                return null;
            }

            const diagonal = (slot === 1 ? [0, 2] : [1]).map(index => ({
                card: enemy.battlefield[index],
                cardOwner: enemy
            }));

            const targets = [...diagonal, { card: owner.productionZone[slot], cardOwner: owner }]
                .filter(({ card }) => card && Number(card.health) > 0);

            const status = params.status ?? "freeze";

            const events = targets
                .map(({ card, cardOwner }) => applyStatus(card, status, params.amount ?? 1, {
                    owner: cardOwner,
                    source: creature,
                    duringCombat: false,
                    immune: isStatusBlocked(cardOwner, card, status)
                }))
                .filter(Boolean)
                .map(event => ({ ...event, trigger: "onBeforeAttack" }));

            return events.length > 0 ? events : null;
        }
    };
}

// EVENTO (ID 127): como la 85, pero con Recursos en lugar de Combustible y solo si va a atacar
// (con condition: "willAttack"). Aplica un estado a TODAS las criaturas del Campo de Batalla rival.
// Sin objetivos o sin recursos suficientes no se activa ni se gasta nada.
// params: { status, amount?, cost, zone?, condition? }
function statusEnemiesForCostTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { gameState, owner, creature } = ctx;

            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            const enemy = gameState?.players.find(player => player !== owner);
            const targets = (enemy?.battlefield ?? []).filter(card => card && Number(card.health) > 0);

            if (targets.length === 0) {
                return null;
            }

            const events = payCost(owner, creature, params.cost, trigger);

            if (!events) {
                return null;
            }

            for (const target of targets) {

                const event = applyStatus(target, params.status, params.amount ?? 1, {
                    owner: enemy,
                    source: creature,
                    immune: isStatusBlocked(enemy, target, params.status)
                });

                if (event) {
                    events.push({ ...event, trigger });
                }
            }

            return events;
        }
    };
}

// MARCA (ID 123 y 124): la transformación por Salud la resuelve resolveHealthTransforms.
// params: { into, atLeast? | atMost? }
//   atLeast: se transforma cuando su Salud SUBE y queda en ese valor o más.
//   atMost:  se transforma cuando su Salud BAJA y queda en ese valor o menos.
function transformOnHealthTemplate() {
    return {
        trigger: null,

        healthTransformTarget({ seen, now }, params) {

            if (params.atLeast !== undefined && now > seen && now >= params.atLeast) {
                return params.into;
            }

            if (params.atMost !== undefined && now < seen && now <= params.atMost) {
                return params.into;
            }

            return null;
        }
    };
}

// Revisa a todas las criaturas del tablero: si su Salud cambió desde la última revisión y
// cumple la condición de alguna habilidad "transformOnHealth", se transforma.
// Devuelve los eventos (trigger "onHealthChange") para la interfaz.
export function resolveHealthTransforms(gameState) {

    const events = [];

    for (const player of gameState.players) {
        for (const creature of [...player.battlefield, ...player.productionZone]) {

            if (!creature) {
                continue;
            }

            const seen = creature.healthSeen;
            const now = Number(creature.health);

            creature.healthSeen = now;

            // Primera vez que se ve, sin cambios, o a punto de caer: nada que hacer.
            if (seen === undefined || seen === now || now <= 0) {
                continue;
            }

            for (const ability of CREATURE_ABILITIES[creature.abilityID] ?? []) {

                const intoName = TEMPLATES[ability.template]?.healthTransformTarget?.(
                    { creature, seen, now }, ability.params
                );

                if (!intoName) {
                    continue;
                }

                const form = gameState.creatures.find(card => card.name === intoName);

                if (!form) {
                    console.warn(`transform: no existe la criatura "${intoName}" en el CSV.`);
                    continue;
                }

                events.push(...transformWithEvents(gameState, creature, form, "onHealthChange"));

                // La nueva forma puede haber cambiado su Salud: esa es la nueva referencia.
                creature.healthSeen = Number(creature.health);
                break;
            }
        }
    }

    return events;
}

// REACCIÓN (ID 124): cuando una aliada recibe daño, la portadora pierde Salud para dársela a la herida.
// No puede debilitar a la portadora, no cura a una herida con Sangrado (salvo ID 112)
// y tiene un máximo de usos por ronda (creature.allyHealUses se reinicia al cerrar la ronda).
// params: { cost, heal, perRound }
function healAllyOnDamageTemplate() {
    return {
        trigger: "onAllyDamaged",

        run({ owner, creature, victim }, params) {

            const cost = params.cost ?? 1;
            const limit = params.perRound ?? 2;

            if (!victim || victim === creature || Number(victim.health) <= 0) {
                return null;
            }

            // Debe quedarle al menos 1 de Salud.
            if (Number(creature.health) <= cost) {
                return null;
            }

            if ((creature.allyHealUses ?? 0) >= limit || healthBlocked(victim)) {
                return null;
            }

            const changes = boostCreature(victim, { health: params.heal });

            if (Object.keys(changes).length === 0) {
                return null;
            }

            creature.health = Number(creature.health) - cost;
            creature.allyHealUses = (creature.allyHealUses ?? 0) + 1;

            return [
                { type: "stats", trigger: "onAllyDamaged", playerId: owner.id, creature, source: creature, changes: { health: -cost } },
                { type: "stats", trigger: "onAllyDamaged", playerId: owner.id, creature: victim, source: creature, changes }
            ];
        }
    };
}

// Paga un costo de recursos y devuelve los eventos (gasto + reacciones de las aliadas), o null si no alcanza.
function payCost(owner, creature, cost, trigger) {

    if (!spendResources(owner, cost)) {
        return null;
    }

    const events = [{
        type: "spend",
        trigger,
        playerId: owner.id,
        creature,
        source: creature,
        spent: Object.entries(cost).map(([resource, amount]) => ({ resource, amount }))
    }];

    for (const ally of [...owner.battlefield, ...owner.productionZone]) {

        if (!ally || ally === creature || Number(ally.health) <= 0) {
            continue;
        }

        events.push(
            ...triggerAbilities(ally, "onAllySpend", { owner, spender: creature, spent: cost })
                .map(event => ({ ...event, trigger, source: creature }))
        );
    }

    return events;
}

// EVENTO (ID 121): al debilitarse una aliada, paga un costo y se transforma.
// params: { into, cost? }
function transformOnAllyDeathTemplate() {
    return {
        trigger: "onAllyDeath",

        run(ctx, params) {

            const { gameState, owner, creature, fallen } = ctx;

            if (!gameState || !fallen || Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            const form = gameState.creatures.find(card => card.name === params.into);

            if (!form) {
                console.warn(`transform: no existe la criatura "${params.into}" en el CSV.`);
                return null;
            }

            const events = [];

            if (params.cost) {

                const paid = payCost(owner, creature, params.cost, "onAllyDeath");

                if (!paid) {
                    return null;
                }

                events.push(...paid);
            }

            events.push(...transformWithEvents(gameState, creature, form, "onAllyDeath"));

            return events;
        }
    };
}

// EVENTO (ID 122): al debilitarse una aliada, paga un costo e invoca una criatura fantasma
// en el espacio de la caída (si sigue libre). params: { creature, cost?, oncePerRound? }
function summonOnAllyDeathTemplate() {
    return {
        trigger: "onAllyDeath",

        run(ctx, params) {

            const { gameState, owner, creature, fallen, summonCreature, deathZone, deathSlot } = ctx;

            if (!summonCreature || !gameState || !fallen || Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.oncePerRound && creature.allySummonUsed) {
                return null;
            }

            if (!gameState.creatures.some(card => card.name === params.creature)) {
                console.warn(`summon: no existe la criatura "${params.creature}" en el CSV.`);
                return null;
            }

            const zone = deathZone ?? "battlefield";

            // Solo en el espacio donde cayó, y solo si sigue libre
            // (la 104 ya pudo ocuparlo, o una carta devorada espera entrar ahí).
            if (!Number.isInteger(deathSlot) || deathSlot < 0 || owner[zone]?.[deathSlot]) {
                return null;
            }

            if (owner.successions?.some(entry => entry.zone === zone && entry.slot === deathSlot)) {
                return null;
            }

            const events = [];

            if (params.cost) {

                const paid = payCost(owner, creature, params.cost, "onAllyDeath");

                if (!paid) {
                    return null;
                }

                events.push(...paid);
            }

            creature.allySummonUsed = true;

            events.push(
                ...summonCreature(params.creature, deathSlot, zone).map(event =>
                    event.type === "summon" ? { ...event, trigger: "onAllyDeath", source: creature } : event
                )
            );

            return events;
        }
    };
}

// AURA PROPIA (ID 81 y 82): solo mientras la carta esté Transformada.
// La bandera "transformed" la pone transformCreature y se quita al ir al Cementerio.
// params: { attack?, health? }
function transformedAuraTemplate() {
    return {
        trigger: null,

        aura({ creature, target }, params) {

            if (target !== creature || !creature.transformed) {
                return null;
            }

            return { attack: params.attack ?? 0, health: params.health ?? 0 };
        }
    };
}

// EVENTO (ID 84): al transformarse EN esta carta, mejora permanente.
// params: { attack?, health? }
function boostOnTransformTemplate() {
    return {
        trigger: "onTransformed",

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const events = [];
            const changes = boostCreature(creature, { attack: params.attack, health: params.health });

            if (Object.keys(changes).length > 0) {
                events.push({ type: "stats", playerId: owner.id, creature, changes });
            }

            // Contadores (Armadura, Adrenalina): params.counters = { armor: 3 }
            for (const [counter, amount] of Object.entries(params.counters ?? {})) {
                events.push(
                    ...(changeCounterWithReactions(owner, creature, counter, amount, creature, "onTransformed") ?? [])
                );
            }

            return events.length > 0 ? events : null;
        }
    };
}

// EVENTO (ID 85): gasta Combustible para aplicar un estado a TODAS las criaturas
// del Campo de Batalla rival. Sin Combustible o sin objetivos, no hace nada.
// params: { status, amount?, gasoline? (por defecto 1), zone?, condition? }
function gasolineStatusOnEnemiesTemplate(trigger) {
    return {
        trigger,

        run(ctx, params) {

            const { gameState, owner, creature } = ctx;

            // Igual que la 80: aturdida o congelada no usa la habilidad.
            if (Number(creature.health) <= 0 || !canAct(creature)) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            if (!conditionMet(params.condition, ctx)) {
                return null;
            }

            const enemy = gameState?.players.find(player => player !== owner);

            const targets = (enemy?.battlefield ?? []).filter(card =>
                card && Number(card.health) > 0
            );

            const cost = params.gasoline ?? 1;

            if (targets.length === 0 || (owner.gasoline ?? 0) < cost) {
                return null;
            }

            owner.gasoline -= cost;

            const events = [{
                type: "spend",
                trigger,
                playerId: owner.id,
                creature,
                source: creature,
                spent: [{ resource: "gasoline", amount: cost }]
            }];

            for (const target of targets) {

                const event = applyStatus(target, params.status, params.amount ?? 1, {
                    owner: enemy,
                    source: creature,
                    immune: isStatusBlocked(enemy, target, params.status)
                });

                if (event) {
                    events.push({ ...event, trigger });
                }
            }

            return events;
        }
    };
}

// EVENTO (ID 86): al entrar al tablero, si hay un aliado con el nombre indicado,
// coloca un Terreno. La colocación en sí la hace setupGame.js (summonTerrain).
// params: { terrain: "Devónico", ally: "Dunkleosteus" }
function summonTerrainOnEnterTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ owner, creature, summonTerrain }, params) {

            if (!summonTerrain) {
                return null;
            }

            const hasAlly = [...owner.battlefield, ...owner.productionZone].some(card =>
                card &&
                card !== creature &&
                card.name === params.ally &&
                Number(card.health) > 0
            );

            return hasAlly ? summonTerrain(params.terrain) : null;
        }
    };
}

// EVENTO (ID 87): al golpear aplica UNO de varios estados, elegido al azar
// con la misma probabilidad (una moneda), nunca los dos.
// params: { options: [{ status, amount? }, ...] }
function randomStatusOnHitTemplate() {
    return {
        trigger: "onHit",

        run({ gameState, creature, victim }, params) {

            // Un jugador no tiene estados.
            if (!victim || victim.battlefield) {
                return null;
            }

            const targetOwner = findOwner(gameState, victim);

            if (!targetOwner) {
                return null;
            }

            const pick = params.options[Math.floor(random() * params.options.length)];

            const event = applyStatus(victim, pick.status, pick.amount ?? 1, {
                owner: targetOwner,
                source: creature,
                duringCombat: Boolean(gameState?.inCombat),
                immune: isStatusBlocked(targetOwner, victim, pick.status)
            });

            return event ? { ...event, trigger: "onHit" } : null;
        }
    };
}

// EVENTO (ID 91): al golpear aplica Veneno igual al daño infligido.
function poisonFromDamageTemplate() {
    return {
        trigger: "onHit",

        run({ gameState, owner, creature, victim, damage }) {

            const dealt = Number(damage) || 0;

            if (dealt <= 0 || !victim || victim.battlefield) {
                return null;
            }

            const targetOwner = findOwner(gameState, victim);

            if (!targetOwner) {
                return null;
            }

            const event = applyStatus(victim, "poison", dealt + alliedPoisonBonus(owner, creature), {
                owner: targetOwner,
                source: creature,
                duringCombat: Boolean(gameState?.inCombat),
                immune: isStatusBlocked(targetOwner, victim, "poison")
            });

            return event ? { ...event, trigger: "onHit" } : null;
        }
    };
}

// ===== PLANTILLAS DE TERRENO =====

// EVENTO: al inicio del combate cambia la Salud de la criatura.
// params: { amount, condition? }   amount > 0 sube (permanente); amount < 0 baja.
function healthOnCombatStartTemplate() {
    return {
        trigger: "onCombatStart",

        run(ctx, params) {

            const { owner, creature } = ctx;
            const amount = params.amount ?? 0;

            if (!amount || Number(creature.health) <= 0 || !carrierMet(params.condition, ctx)) {
                return null;
            }

            let changes;

            if (amount > 0) {
                changes = boostCreature(creature, { health: amount });

                if (Object.keys(changes).length === 0) {
                    return null;   // Sangrado: no puede ganar Salud
                }
            } else {
                creature.health = Number(creature.health) + amount;
                changes = { health: amount };
            }

            return { type: "stats", playerId: owner.id, creature, changes };
        }
    };
}

// AURA PROPIA: mientras la condición se cumpla, la criatura recibe el bono.
// params: { attack?, health?, condition? }
function conditionalAuraTemplate() {
    return {
        trigger: null,

        aura({ creature, target, owner }, params) {

            if (target !== creature || !carrierMet(params.condition, { creature, owner })) {
                return null;
            }

            return { attack: params.attack ?? 0, health: params.health ?? 0 };
        }
    };
}

// PASIVA: +X a la producción de UN recurso (solo si la criatura ya lo produce).
// params: { resource: "egg", amount, condition? }
function resourceProductionBonusTemplate() {
    return {
        trigger: null,

        modifyResourceProduction(ctx, params) {

            if (ctx.resource !== params.resource) {
                return 0;
            }

            return carrierMet(params.condition, ctx) ? params.amount : 0;
        }
    };
}

// PASIVA: la propia criatura es inmune a estos estados.
// params: { statuses?: [...] (por defecto los cuatro), condition? }
function creatureStatusImmunityTemplate() {
    return {
        trigger: null,

        grantsCreatureStatusImmunity({ creature, owner, status }, params) {

            const statuses = params.statuses ?? ["burn", "poison", "bleed", "stun", "freeze"];

            return statuses.includes(status) && carrierMet(params.condition, { creature, owner });
        }
    };
}

// EVENTO (Terreno): al inicio del combate mejora (permanente) a cada criatura que cumpla
// la condición, UNA sola vez por Terreno colocado. Las que entren después la reciben
// en el siguiente combate.
// params: { attack?, health?, counters?: { adrenaline: 2 }, condition? }
function boostOnceTemplate() {
    return {
        trigger: "onCombatStart",

        run(ctx, params) {

            const { owner, creature } = ctx;
            const terrain = owner.terrain;

            if (!terrain || Number(creature.health) <= 0 || !carrierMet(params.condition, ctx)) {
                return null;
            }

            // Registro de las criaturas que ya lo recibieron (vive en la carta de Terreno).
            terrain.affected ??= new WeakSet();

            if (terrain.affected.has(creature)) {
                return null;
            }

            terrain.affected.add(creature);

            const events = [];
            const changes = boostCreature(creature, { attack: params.attack, health: params.health });

            if (Object.keys(changes).length > 0) {
                events.push({ type: "stats", playerId: owner.id, creature, changes });
            }

            // Contadores (Adrenalina): params.counters = { adrenaline: 2 }
            for (const [counter, amount] of Object.entries(params.counters ?? {})) {
                events.push(
                    ...(changeCounterWithReactions(owner, creature, counter, amount, terrain, "onCombatStart") ?? [])
                );
            }

            return events.length > 0 ? events : null;
        }
    };
}

// EVENTO (Terreno): al inicio de CADA combate mejora (permanente) a cada criatura que cumpla
// la condición mientras el Terreno siga en juego.
// params: { attack?, health?, counters?: { adrenaline: 2 }, condition? }
function boostEveryCombatTemplate() {
    return {
        trigger: "onCombatStart",

        run(ctx, params) {

            const { owner, creature } = ctx;
            const terrain = owner.terrain;

            if (!terrain || Number(creature.health) <= 0 || !carrierMet(params.condition, ctx)) {
                return null;
            }

            const events = [];
            const changes = boostCreature(creature, { attack: params.attack, health: params.health });

            if (Object.keys(changes).length > 0) {
                events.push({ type: "stats", playerId: owner.id, creature, changes });
            }

            for (const [counter, amount] of Object.entries(params.counters ?? {})) {
                events.push(
                    ...(changeCounterWithReactions(owner, creature, counter, amount, terrain, "onCombatStart") ?? [])
                );
            }

            return events.length > 0 ? events : null;
        }
    };
}

// PASIVA: "+X a la producción de TODOS los recursos que ya produce" mientras se cumpla la condición.
// params: { amount, condition? }
function conditionalProductionTemplate() {
    return {
        trigger: null,

        modifyProduction(ctx, params) {
            return conditionMet(params.condition, ctx) ? params.amount : 0;
        }
    };
}

// PASIVA: produce un recurso que NO está en su producción base mientras se cumpla la condición.
// params: { resource, amount, condition? }
function grantProductionTemplate() {
    return {
        trigger: null,

        modifyGrantedProduction(ctx, params) {

            if (ctx.resource !== params.resource) {
                return 0;
            }

            return conditionMet(params.condition, ctx) ? params.amount : 0;
        }
    };
}

const DEVOUR_TEMPLATES = new Set(["devourOnEnter"]);

// ¿Tiene alguna habilidad relacionada con Devorar? (esas cartas no se pueden devorar)
export function hasDevourAbility(card) {
    const list = CREATURE_ABILITIES[card?.abilityID] ?? [];
    return list.some(entry => DEVOUR_TEMPLATES.has(entry.template));
}

export function canBeDevoured(card) {
    return !!card && !card.isUtility && !hasDevourAbility(card);
}

// ID 105: al entrar al tablero, el jugador puede devorar una criatura de su mano.
// Solo deja la decisión pendiente (owner.pendingDevour); se resuelve con la acción "devour".
function devourOnEnterTemplate() {
    return {
        trigger: "onEnterBoard",

        run({ owner, creature, gameState }, params) {

            // Solo si la colocó el jugador del turno (no invocadas ni sucesoras).
            if (!gameState || owner !== gameState.currentPlayer || creature.ghost) {
                return null;
            }

            if (Number(creature.health) <= 0 || creature.devoured || owner.pendingDevour) {
                return null;
            }

            if (!owner.hand.some(card => canBeDevoured(card))) {
                return null;
            }

            owner.pendingDevour = { carrier: creature, stats: params.stats ?? {} };

            return null;   // sin evento: la interfaz abre su propio menú
        }
    };
}

// EVENTO (ID 103): al golpear a una criatura, le roba todo un contador (si tiene).
// Se ejecuta antes del daño: si el golpe la derrota, ya no queda nada que devolver.
// params: { counter }
function stealCounterOnHitTemplate() {
    return {
        trigger: "onHit",

        run({ gameState, owner, creature, victim }, params) {

            // Un jugador no tiene contadores.
            if (Number(creature.health) <= 0 || !victim || victim.battlefield) {
                return null;
            }

            const victimOwner = findOwner(gameState, victim);
            const amount = getCounter(victim, params.counter);

            if (!victimOwner || !(amount > 0)) {
                return null;
            }

            const removed = changeCounter(victim, params.counter, -amount, { owner: victimOwner, source: creature });

            if (!removed) {
                return null;
            }

            const gained = changeCounterWithReactions(owner, creature, params.counter, amount, creature, "onHit") ?? [];

            return [
                { ...removed, trigger: "onHit", stolenBy: creature },
                ...gained.map(event => event.type === "counter" ? { ...event, victim } : event)
            ];
        }
    };
}

// EVENTO (ID 104): al caer, invoca una criatura en SU MISMO espacio (zona y carril).
// params: { creature, condition? }   ctx lo pone sendToGraveyard (setupGame.js)
function summonInPlaceOnDeathTemplate() {
    return {
        trigger: "onDeath",

        run(ctx, params) {

            const { gameState, owner, creature, summonCreature, deathSlot, deathZone } = ctx;

            if (!summonCreature || !gameState || !conditionMet(params.condition, ctx)) {
                return null;
            }

            if (!gameState.creatures.some(card => card.name === params.creature)) {
                console.warn(`summon: no existe la criatura "${params.creature}" en el CSV.`);
                return null;
            }

            const zone = deathZone ?? "battlefield";
            let slot = Number.isInteger(deathSlot) && deathSlot >= 0 ? deathSlot : -1;

            // Si no se conoce el espacio (o ya está ocupado), el primero libre de esa zona.
            if (slot === -1 || owner[zone][slot]) {
                slot = owner[zone].findIndex(card => !card);
            }

            if (slot === -1) {
                return null;
            }

            return summonCreature(params.creature, slot, zone).map(event =>
                event.type === "summon" ? { ...event, trigger: "onDeath", source: creature } : event
            );
        }
    };
}

// PASIVA (ID 106): el daño del portador ignora las habilidades defensivas del objetivo.
function ignoreDefensesTemplate() {
    return { trigger: null, modifyIgnoreDefenses: () => 1 };
}

// PASIVA: el daño del portador ignora la Armadura del objetivo.
function ignoreArmorTemplate() {
    return { trigger: null, modifyIgnoreArmor: () => 1 };
}

// EVENTO (ID 68): al renovar la mano, la portadora se mejora según las cartas robadas.
// params: { count, perDrawn: [{ match: { campo: valor }, stats: { attack?, health? } }] }
// Una carta que cumple varias reglas cuenta para todas. ctx.drawn lo pone useActiveAbility.
function redrawHandTemplate() {
    return {
        trigger: "onActivate",

        run({ owner, creature, drawn }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            const total = { attack: 0, health: 0 };

            for (const rule of params.perDrawn ?? []) {

                const matches = (drawn ?? []).filter(card =>
                    card && !card.isUtility &&
                    Object.entries(rule.match ?? {}).every(([key, value]) => card[key] === value)
                ).length;

                for (const stat of ["attack", "health"]) {
                    total[stat] += matches * (rule.stats?.[stat] ?? 0);
                }
            }

            const changes = boostCreature(creature, total);

            if (Object.keys(changes).length === 0) {
                return null;
            }

            return { type: "stats", trigger: "onActivate", playerId: owner.id, creature, changes };
        }
    };
}

// EVENTO (Terreno): al inicio del combate, cada criatura gana un contador.
// params: { counter, amount?, condition? }
function counterOnCombatStartTemplate() {
    return {
        trigger: "onCombatStart",

        run(ctx, params) {

            const { owner, creature } = ctx;

            if (Number(creature.health) <= 0 || !carrierMet(params.condition, ctx)) {
                return null;
            }

            return changeCounterWithReactions(
                owner, creature, params.counter, params.amount ?? 1, owner.terrain, "onCombatStart"
            );
        }
    };
}

// PASIVA (ID 108): al elegir objetivo prioriza las esquinas rivales (lo lee planAttacks).
function cornerHunterTemplate() {
    return { trigger: null, modifyCornerHunter: () => 1 };
}

// EVENTO (ID 109): al caer, coloca un Terreno fantasma. ctx.summonTerrain lo pone sendToGraveyard.
// params: { terrain: "Nombre exacto en el CSV de utilidades" }
function summonTerrainOnDeathTemplate() {
    return {
        trigger: "onDeath",

        run({ creature, summonTerrain }, params) {

            if (!summonTerrain) {
                return null;
            }

            return summonTerrain(params.terrain).map(event =>
                event.type === "terrain" ? { ...event, trigger: "onDeath", source: creature } : event
            );
        }
    };
}

// EVENTO (ID 107): la primera aliada que cae mientras la portadora está en el tablero
// le deja su habilidad (y su texto). Solo ocurre una vez; al caer la portadora, la recupera.
function copyAbilityOnAllyDeathTemplate() {
    return {
        trigger: "onAllyDeath",

        run({ owner, creature, fallen }, params) {

            if (!fallen || creature.copyUsed || Number(creature.health) <= 0) {
                return null;
            }

            creature.copyUsed = true;
            creature.originalAbility ??= { abilityID: creature.abilityID, abilityText: creature.abilityText };

            creature.abilityID = fallen.abilityID;
            creature.abilityText = fallen.abilityText;
            creature.productionTicks = 0;   // el contador era de la habilidad anterior

            return {
                type: "copyAbility",
                trigger: "onAllyDeath",
                playerId: owner.id,
                creature,
                from: fallen,
                abilityText: creature.abilityText
            };
        }
    };
}

// PASIVA (Terreno): reduce un monto fijo el daño que recibe la propia criatura si cumple
// la condición. Cada entrada suma, así que varias condiciones se acumulan.
// params: { amount, condition? }
function damageTakenFlatTemplate() {
    return {
        trigger: null,
        modifyDamageTakenFlat: (ctx, params) => carrierMet(params.condition, ctx) ? params.amount : 0
    };
}

// Habilidades de uso limitado: plantilla -> ¿ya se consumió en esta carta?
// Para una habilidad nueva de usos limitados, añade aquí su plantilla.
const EXHAUSTED_CHECKS = {
    preventDeath: creature => Boolean(creature.deathPrevented),
    summonOnAllyDeath: creature => Boolean(creature.allySummonUsed),
};

// ¿Todas las habilidades limitadas de la carta ya se gastaron? (false si no tiene ninguna)
export function isAbilityExhausted(creature) {

    const limited = (CREATURE_ABILITIES[creature?.abilityID] ?? [])
        .filter(ability => EXHAUSTED_CHECKS[ability.template]);

    return limited.length > 0 &&
        limited.every(ability => EXHAUSTED_CHECKS[ability.template](creature));
}

// PASIVA (ID 112): el Sangrado le suma Salud en lugar de restarla y no le bloquea ganarla.
function bleedHealsTemplate() {
    return { trigger: null, modifyBleedHeals: () => 1 };
}

// PASIVA (ID 111): reparte su golpe a la mitad con la carta de detrás (o el jugador).
function splitDamageTemplate() {
    return { trigger: null, modifySplitDamage: () => 1 };
}

// Enlace jugador <-> rival (para auras que miran el tablero contrario). No crea referencias circulares.
const rivals = new WeakMap();

export function linkPlayers(a, b) {
    rivals.set(a, b);
    rivals.set(b, a);
}

export const rivalOf = owner => rivals.get(owner) ?? null;

// AURA PROPIA (ID 112): mientras haya una criatura rival con ese nombre en su tablero.
// params: { rival, attack?, health? }
function rivalAuraTemplate() {
    return {
        trigger: null,

        aura({ creature, target, owner }, params) {

            if (target !== creature) {
                return null;
            }

            const rival = rivalOf(owner);

            const present = rival && [...rival.battlefield, ...rival.productionZone].some(card =>
                card && card.name === params.rival && Number(card.health) > 0
            );

            return present ? { attack: params.attack ?? 0, health: params.health ?? 0 } : null;
        }
    };
}

// EVENTO (ID 110): convierte un contador en otro contador ("to") o en una estadística
// permanente ("stat"), 1 a 1 (o según "ratio"). Pierde todo el contador de origen.
// params: { from, to? | stat?, ratio?, zone? }
function convertCounterTemplate(trigger) {
    return {
        trigger,

        run({ owner, creature }, params) {

            if (Number(creature.health) <= 0) {
                return null;
            }

            if (params.zone && creature.boardZone !== params.zone) {
                return null;
            }

            const amount = getCounter(creature, params.from);

            if (!(amount > 0)) {
                return null;
            }

            const gained = Math.floor(amount * (params.ratio ?? 1));
            const lost = changeCounter(creature, params.from, -amount, { owner, source: creature });

            if (!lost) {
                return null;
            }

            const events = [{ ...lost, trigger }];

            if (params.to) {
                events.push(...(changeCounterWithReactions(owner, creature, params.to, gained, creature, trigger) ?? []));
            } else if (params.stat) {

                const changes = boostCreature(creature, { [params.stat]: gained });

                if (Object.keys(changes).length > 0) {
                    events.push({ type: "stats", trigger, playerId: owner.id, creature, source: creature, changes });
                }
            }

            return events;
        }
    };
}

const TEMPLATES = {
    productionOnKill:   productionTemplate("onKill"),
    productionOnHit:    productionTemplate("onHit"),
    attackPerCopy:      attackPerCopyTemplate(),
    growthPerRound:     growthPerRoundTemplate(),
    healthPerRound:     healthPerRoundTemplate(),
    damageDealt:        damageDealtTemplate(),
    damageTaken:        damageTakenTemplate(),
    allyFlatReduction:  allyFlatReductionTemplate(),
    perCopy: perCopyTemplate(),
    copyBoostOnEnter: copyBoostOnEnterTemplate(),
    productionOnDeath: productionTemplate("onDeath"),
    allyAura: allyAuraTemplate(),
    laneSwap: laneSwapTemplate(),
    boostOnce: boostOnceTemplate(),
    boostBeforeAttack: costBoostTemplate("onBeforeAttack"),
    boostOnRoundEnd:   costBoostTemplate("onRoundEnd"),
    boostOnCombatStart: costBoostTemplate("onCombatStart"),
    rewardAllySpend:    rewardAllySpendTemplate(),
    rarityLeader:  rarityLeaderTemplate(),
    reflectDamage: reflectDamageTemplate(),
    preventDeath:  preventDeathTemplate(),
    boostOnEnterBoard:  costBoostTemplate("onEnterBoard"),
    periodicProduction: periodicProductionTemplate(),
    stealResource:      stealResourceTemplate(),
    ignoreBattlefield:  ignoreBattlefieldTemplate(),
    sacrificeAlly:      sacrificeAllyTemplate(),
    boostOnKill:           costBoostTemplate("onKill"),
    boostOnDeath:          costBoostTemplate("onDeath"),
    productionOnEnterBoard: productionTemplate("onEnterBoard"),
    statusOnHit:    statusTemplate("onHit"),
    statusOnHitBy:  statusTemplate("onHitBy"),
    statusImmunity: statusImmunityTemplate(),
    statusOnKilledBy: statusTemplate("onKilledBy"),
    poisonBoost:            poisonBoostTemplate(),
    attackDebuffOnKilledBy: attackDebuffOnKilledByTemplate(),
    healthFromDamage:       healthFromDamageTemplate(),
    swapEnemyZones:         swapEnemyZonesTemplate(),
    randomProduction:       randomProductionTemplate(),
    revealOpponentCard:     revealOpponentCardTemplate(),
    stunRandomBeforeAttack: randomEnemyStatusBeforeAttackTemplate(),
    blockOverkill: blockOverkillTemplate(),
    redrawHand: redrawHandTemplate(),
    peekDeck:   sacrificeAllyTemplate(),
    partnerAura: partnerAuraTemplate(),
    transformOnCombatStart: transformTemplate("onCombatStart"),
    transformedAura:        transformedAuraTemplate(),
    transformOnTerrainChange: transformTemplate("onTerrainChange"),
    transformOnEnterBoard:    transformTemplate("onEnterBoard"),
    boostOnTransform:         boostOnTransformTemplate(),
    statusEnemiesForGasoline: gasolineStatusOnEnemiesTemplate("onCombatStart"),
    healthOnCombatStart:    healthOnCombatStartTemplate(),
    conditionalAura:        conditionalAuraTemplate(),
    resourceProductionBonus: resourceProductionBonusTemplate(),
    creatureStatusImmunity: creatureStatusImmunityTemplate(),
    statusOnEnterLane:      statusOnLaneTemplate("onEnterBoard"),
    statusOnDeathLane:      statusOnLaneTemplate("onDeath"),
    conditionalProduction:  conditionalProductionTemplate(),
    grantProduction:        grantProductionTemplate(),
    summonTerrainOnEnter: summonTerrainOnEnterTemplate(),
    randomStatusOnHit:    randomStatusOnHitTemplate(),
    poisonFromDamage:     poisonFromDamageTemplate(),
    randomProductionOnSummon: randomProductionTemplate("onSummoned"),
    summonOnCombatStart:      summonCreatureTemplate("onCombatStart"),
    counterOnTurnEnd:      counterSelfTemplate("onTurnEnd"),
    counterPerAllyOnEnter: counterPerAllyOnEnterTemplate(),
    counterOnLaneAlly:     counterOnLaneAllyTemplate("onCombatStart"),
    statusForCounterBeforeAttack: statusForCounterBeforeAttackTemplate(),
    boostOnAllyCounterGain:       boostOnAllyCounterGainTemplate(),
    counterFromDamage:            counterFromDamageTemplate(),
    counterFromDamageAfter: counterFromDamageTemplate("onHitResolved"),
    boostSummonedAlly:            boostSummonedAllyTemplate(),
    devourOnEnter: devourOnEnterTemplate(),
    stealCounterOnHit:      stealCounterOnHitTemplate(),
    summonInPlaceOnDeath:   summonInPlaceOnDeathTemplate(),
    ignoreDefenses:         ignoreDefensesTemplate(),
    counterOnCombatStart: counterOnCombatStartTemplate(),
    cornerHunter:           cornerHunterTemplate(),
    summonTerrainOnDeath:   summonTerrainOnDeathTemplate(),
    copyAbilityOnAllyDeath: copyAbilityOnAllyDeathTemplate(),
    damageTakenFlat:        damageTakenFlatTemplate(),
    ignoreArmor:            ignoreArmorTemplate(),
    boostOnRivalBleed:        boostOnRivalBleedTemplate(),
    counterFloorOnEnterBoard: counterFloorTemplate("onEnterBoard"),
    counterFloorOnEnterZone:  counterFloorTemplate("onEnterZone"),
    counterFloorOnRoundEnd:   counterFloorTemplate("onRoundEnd"),
    spendCounterForLanePartner: spendCounterForLanePartnerTemplate(),
    bleedHeals:                 bleedHealsTemplate(),
    splitDamage:                splitDamageTemplate(),
    rivalAura:                  rivalAuraTemplate(),
    counterOnDamaged:           counterSelfTemplate("onDamaged"),
    convertCounterOnCombatStart: convertCounterTemplate("onCombatStart"),
    convertCounterOnCombatEnd:  convertCounterTemplate("onCombatEnd"),
    boostOnCombatEnd:           costBoostTemplate("onCombatEnd"),
    boostEveryCombat: boostEveryCombatTemplate(),
    transformIntoBoard: transformIntoBoardTemplate(),
    ammoCraftBonus:     ammoCraftBonusTemplate(),
    boostOnAnyTransform: costBoostTemplate("onAnyTransform"),
    armorToAttackBeforeAttack: armorToAttackTemplate(),
    randomProductionBoost:     randomProductionBoostTemplate("onProductionStart"),
    transformOnAllyDeath: transformOnAllyDeathTemplate(),
    summonOnAllyDeath:    summonOnAllyDeathTemplate(),
    transformOnHealth:    transformOnHealthTemplate(),
    healAllyOnDamage:     healAllyOnDamageTemplate(),
    transformIntoFront:               transformIntoFrontTemplate(),
    statusDiagonalBeforeAttack:       statusDiagonalBeforeAttackTemplate(),
    statusEnemiesForCostBeforeAttack: statusEnemiesForCostTemplate("onBeforeAttack"),
};

// ---------------------------------------------------------
// 2. ASIGNACIÓN: ID de la criatura (columna ID del CSV)
//    -> lista de habilidades con sus parámetros.
// ---------------------------------------------------------
const CREATURE_ABILITIES = {
//   1: [{ template: "growthPerRound", params: { stat: "production", zone: "productionZone", amount: 1 } }],
  0: [{ template: "productionOnDeath", params: { resource: "meat", amount: 2 } }],
  1: [{ template: "productionOnDeath", params: { resource: "hide", amount: 2, secondResource: "meat", secondAmount: 1 } }],
  2: [{ template: "statusOnHit", params: { status: "poison", amount: 1 } }],
  3: [{ template: "periodicProduction", params: { resource: "metal", amount: 1, every: 2 } }],
  4:  [{ template: "peekDeck",   params: { stats: { health: 1 } } }],
  5: [{ template: "healthPerRound", params: { zone: "any", amount: -1 } }],
  6: [{ template: "boostOnEnterBoard", params: { targets: "self", counters: { armor: 3 } } }],
  7: [{ template: "grantProduction", params: { resource: "polymer", amount: 2, condition: "terrainActive" } }],
  8: [
        { template: "copyBoostOnEnter", params: { attack: 1, health: 1 } },
        { template: "statusOnHit", params: { status: "bleed", amount: 1, perCopy: true } }
  ],
  9: [{ template: "productionOnHit", params: { resource: "meat",  amount: 1, secondResource: "berry", secondAmount: 1 } }],
  10: [{ template: "productionOnKill", params: { resource: "meat", amount: 2, secondResource: "hide", secondAmount: 1 } }],
  11: [{ template: "boostOnDeath", params: { targets: "allies", targetZone: "any", targetFamily: "Reptil", targetType: "Acuático", stats: { attack: 1, health: 1 } } }],
  12: [{ template: "sacrificeAlly", params: { stats: { attack: 2, health: 1 } } }],
  13: [{ template: "productionOnKill", params: { resource: "metal", amount: 2 } }], // Ankylosaurus
  14: [{ template: "boostOnEnterBoard", params: { targets: "allies", targetZone: "productionZone", stats: { health: 1 } } }],
  15: [{ template: "damageDealt",  params: { percent: 50,  condition: "lowerRarity" } }],
  16: [{ template: "preventDeath", params: { health: 1 } }],
  17: [{ template: "statusOnKilledBy", params: { status: "freeze" } }],
  18: [{ template: "productionOnHit", params: { resource: "wood",  amount: 3 } }],
  19: [{ template: "statusOnHit", params: { status: "stun", chance: 0.5, guaranteed: "isAquatic" } }],
  20: [{ template: "preventDeath", params: { health: 1 } }],
  21: [{ template: "ignoreBattlefield", params: {} }],
  22: [{ template: "counterOnTurnEnd", params: { counter: "adrenaline", amount: 3, condition: "terrainActive" } }],
  23: [{ template: "stealResource", params: { amount: 2 } }],
  24: [{ template: "statusOnHit", params: { status: "stun", condition: "lowerRarity" } }],
  25: [
    { template: "copyBoostOnEnter", params: { attack: 3, health: 0 } },
    { template: "boostOnKill", params: { survives: true, targets: "self", stats: { health: 3 } } }
  ],
  26: [{ template: "partnerAura", params: { zone: "battlefield", partner: "Mammoth", attack: 4, health: 3 } }],
  27: [{ template: "copyBoostOnEnter", params: { attack: 3, health: 2 } }],
  28: [{ template: "rewardAllySpend", params: { resource: "egg", stats: { attack: 1, health: 1 } } }],
  29: [{ template: "counterOnTurnEnd", params: { counter: "armor", amount: 2 } }],
  30: [{ template: "boostBeforeAttack", params: { cost: { egg: 1 }, condition: "willFight", targets: "self", stats: { attack: 1, health: 2 } } }],
  31: [
        { template: "statusOnHit", params: { status: "bleed", amount: 5 } },
        { template: "boostOnRivalBleed", params: { stats: { attack: 1 }, counters: { armor: 1 } } }
  ],
  32: [{ template: "boostOnRoundEnd", params: { cost: { meat: 3 }, zone: "battlefield", targets: "allies", targetZone: "battlefield", includeSelf: true, stats: { health: 2 } } }],
  33: [{ template: "boostBeforeAttack", params: { cost: { egg: 1 }, condition: "willAttack", targets: "self", temporary: true, stats: { attack: 4 } } }],
  34: [{ template: "productionOnDeath", params: { resource: "polymer", amount: 3 } }],
  35: [{ template: "copyBoostOnEnter", params: { attack: 3, health: 3, counters: { adrenaline: 4 } } }],
  36: [{ template: "allyFlatReduction", params: { zone: "battlefield", amount: 2 } }],
  37: [{ template: "growthPerRound", params: { stat: "attack", zone: "battlefield", amount: 4 } }],
  38: [{ template: "reflectDamage", params: { amount: 2 } }],
  39: [{ template: "productionOnDeath", params: { resource: "hide", amount: 5, secondResource: "meat", secondAmount: 4 } }],
  40: [{ template: "healthPerRound", params: { zone: "productionZone", amount: 1 } }],
  41: [
        { template: "damageTaken", params: { percent: 50, condition: "inProductionZone" } },
        { template: "counterFloorOnEnterBoard", params: { counter: "armor", amount: 3, zone: "productionZone" } },
        { template: "counterFloorOnEnterZone",  params: { counter: "armor", amount: 3, zone: "productionZone" } },
        { template: "counterFloorOnRoundEnd",   params: { counter: "armor", amount: 3, zone: "productionZone" } }
  ],
  42: [{ template: "boostOnCombatStart", params: { cost: { egg: 3 }, targets: "allies", targetDiet: 3, stats: { attack: 2, health: 2 } } }],
  43: [{ template: "conditionalProduction", params: { amount: 3, condition: "terrainActive" } }],
  44: [{ template: "healthPerRound", params: { zone: "any", amount: -2 } }],
  45: [{ template: "counterPerAllyOnEnter", params: { counter: "adrenaline", perAlly: 2 } }],
  46: [{ template: "rarityLeader", params: { attack: 6, strict: true } }],
  47: [
        { template: "damageDealt", params: { percent: 100, condition: "isAquatic" } },
        { template: "damageTaken", params: { percent: 25, condition: "isAquatic" } },
        { template: "boostOnKill", params: { survives: true, targets: "self", condition: "isAquatic", stats: { health: 4 } } }
  ],
  48: [{ template: "allyAura", params: { targets: "allies", attack: 3, health: 3 } }],
  49: [{ template: "damageTaken", params: { percent: 50, condition: "lowerRarity" } }],
  50: [{ template: "boostOnKill", params: { survives: true, targets: "self", stats: { attack: 3, health: 3 } } }],
  51: [{ template: "statusOnHit", params: { status: "burn", amount: 4 } }],
  52: [
        { template: "counterFromDamageAfter", params: { counter: "armor", percent: 50 } },
        { template: "boostOnKill", params: { survives: true, targets: "self", stats: { attack: 3 } } }
  ],
  53: [{ template: "productionOnEnterBoard", params: { resource: "metal", amount: 1 } }],
  54: [{ template: "boostOnDeath", params: { targets: "allies", targetZone: "any", targetType: "Aéreo", stats: { health: 2 } } }],
  55: [{ template: "boostOnEnterBoard", params: { targets: "allies", targetZone: "any", targetType: "Aéreo", stats: { attack: 2 } } }],
  56: [{ template: "damageDealt",  params: { percent: 250, condition: "isAquatic" } }],
  57: [{ template: "statusOnHit", params: { status: "poison", amount: 3, bonus: { condition: "isTerrestrial", multiplier: 2 } } }],
  58: [{ template: "allyAura", params: { targets: "allies", nameContains: "Raptor", attack: 2, health: 3 } }],
  59: [{ template: "allyAura", params: { targets: ["Ichthyosaurus"], attack: 2, health: 3 } }],
  60: [{ template: "laneSwap", params: { enemy: true } }],
  61: [{ template: "laneSwap", params: { ally: true } }],
  62: [{ template: "laneSwap", params: { ally: true, enemy: true } }],
  63: [{ template: "damageDealt",  params: { percent: 100, condition: "isDesert" } }],
  64: [{ template: "boostBeforeAttack", params: { condition: ["evenRound", "willAttack"], targets: "self", temporary: true, stats: { attack: 3, health: 3 } } }],
  65: [{ template: "statusOnHitBy", params: { status: "poison", amount: 2 } }],
  66: [{ template: "poisonBoost", params: { amount: 2 } }],
  67: [{ template: "statusImmunity", params: { zone: "battlefield", statuses: ["burn", "freeze"] } }],
  68: [{ template: "redrawHand", params: { count: 5, perDrawn: [
        { match: { type: "Aéreo" },      stats: { health: 1 } },
        { match: { habitat: "Jungla" },  stats: { attack: 1 } }
  ] } }],
  69: [{ template: "attackDebuffOnKilledBy", params: { amount: 1, min: 1 } }],
  70: [{ template: "healthFromDamage", params: { percent: 50 } }],
  71: [{ template: "swapEnemyZones", params: {} }],
  72: [{ template: "allyAura", params: { targets: "allies", targetType: "Aéreo", attack: 3, health: 3 }}],
  73: [{ template: "statusOnKilledBy", params: { status: "poison", amount: 2 } }],
  74: [{ template: "randomProduction", params: { amount: 1 } }],
  75: [{ template: "revealOpponentCard", params: {} }],
  76: [{ template: "damageDealt",  params: { percent: 100, condition: "isTerrestrial" } }],
  77: [
        { template: "statusOnEnterLane", params: { status: "freeze" } },
        { template: "statusOnDeathLane", params: { status: "freeze" } }
  ],
  78: [
        { template: "statusOnHit", params: { status: "burn", amount: 2 } },
        { template: "statusOnHit", params: { status: "bleed", amount: 3 } },
        { template: "statusOnHit", params: { status: "stun", condition: "isAerial" } }
  ],
  79: [
        { template: "statusOnHit", params: { status: "burn", amount: 2 } },
        { template: "statusOnHit", params: { status: "poison", amount: 2 } }
  ],
  80: [{ template: "stunRandomBeforeAttack", params: { zone: "battlefield", condition: "oddRound" } }],
  81: [
        { template: "transformedAura", params: { attack: 4 } },
        { template: "transformOnCombatStart", params: { into: "Gigantophis Enroscado", condition: "evenRound" } }
  ],
  82: [
        { template: "transformedAura", params: { health: 4 } },
        { template: "transformOnCombatStart", params: { into: "Gigantophis", condition: "oddRound" } }
  ],
  83: [
        { template: "transformOnTerrainChange", params: { into: "Anomalocaris Desarrollado", condition: "terrainActive" } },
        { template: "transformOnEnterBoard",    params: { into: "Anomalocaris Desarrollado", condition: "terrainActive" } }
  ],
  84: [
        { template: "boostOnTransform", params: { attack: 3, health: 3 } },
        { template: "transformOnTerrainChange", params: { into: "Anomalocaris", condition: "!terrainActive" } },
        { template: "transformOnEnterBoard",    params: { into: "Anomalocaris", condition: "!terrainActive" } }
  ],
  85: [{ template: "statusEnemiesForGasoline", params: { gasoline: 1, status: "burn", amount: 3 } }],
  86: [{ template: "summonTerrainOnEnter", params: { terrain: "Devónico", ally: "Dunkleosteus" } }],
  87: [{ template: "randomStatusOnHit", params: { options: [{ status: "burn", amount: 3 }, { status: "freeze" }] } }],
  88: [{ template: "boostOnDeath", params: { targets: "allies", targetZone: "any", targetType: "Acuático", stats: { health: 2 } } }],
  89: [{ template: "boostOnEnterBoard", params: { targets: "allies", targetZone: "any", targetType: "Acuático", stats: { attack: 2 } } }],
  90: [{ template: "boostOnCombatStart", params: { cost: { egg: 2 }, targets: "allies", targetZone: "battlefield", targetType: "Acuático", stats: { health: 2 } } }],
  91: [{ template: "poisonFromDamage", params: {} }],
  92: [{ template: "summonOnCombatStart", params: { creature: "Cretotrigona Obrera", cost: { berry: 2, meat: 2 } } }],
  93: [
        { template: "randomProductionOnSummon", params: { amount: 1 } },
        { template: "healthPerRound", params: { zone: "any", amount: -1 } }
  ],
  94: [{ template: "boostOnCombatStart", params: { cost: { berry: 2 }, targets: "self", counters: { adrenaline: 4 } } }],
  95: [{ template: "counterOnLaneAlly", params: { counter: "adrenaline", amount: 1, zone: "productionZone" } }],
  96: [{ template: "boostOnDeath", params: { targets: "allies", targetZone: "any", targetFamily: "Mamífero", targetType: "Acuático", stats: { attack: 1, health: 1 } } }],
  97: [{ template: "statusOnHitBy", params: { status: "poison", amount: 1 } }],
  98: [{ template: "spendCounterForLanePartner", params: { spend: { counter: "adrenaline", amount: 6 }, grant: { counter: "armor", amount: 4 } } }],
  99: [{ template: "boostOnAllyCounterGain", params: { counter: "adrenaline", stats: { attack: 2 } } }],
  100: [{ template: "counterFromDamage", params: { counter: "adrenaline" } }],
  101: [{ template: "damageDealt",  params: { percent: 50, condition: "isTerrestrial" } }],
  102: [{ template: "boostSummonedAlly", params: { stats: { attack: 1, health: 1 } } }],
  103: [{ template: "stealCounterOnHit", params: { counter: "adrenaline" } }],
  104: [{ template: "summonInPlaceOnDeath", params: { creature: "Kaprosuchus", condition: "terrainActive" } }],
  105: [{ template: "devourOnEnter", params: { stats: { attack: 2, health: 2 } } }],
  106: [
    { template: "ignoreDefenses", params: {} },
    { template: "ignoreArmor", params: {} }
  ],
  107: [{ template: "copyAbilityOnAllyDeath", params: {} }],
  108: [{ template: "cornerHunter", params: {} }],
  109: [{ template: "summonTerrainOnDeath", params: { terrain: "Nube de Pólen" } }],
  110: [
        { template: "counterOnDamaged", params: { counter: "adrenaline", amount: 3 } },
        { template: "convertCounterOnCombatStart", params: { from: "adrenaline", to: "armor" } },
        { template: "convertCounterOnCombatEnd", params: { from: "armor", stat: "attack" } }
  ],
  111: [
        { template: "splitDamage", params: {} },
        { template: "boostOnCombatEnd", params: { targets: "self", stats: { attack: 2 } } }
  ],
  112: [
        { template: "statusOnHitBy", params: { status: "bleed", amount: 2, target: "self" } },
        { template: "bleedHeals", params: {} },
        { template: "rivalAura", params: { rival: "Megalodon", attack: 6, health: 6 } }
  ],
  113: [{ template: "counterOnLaneAlly", params: { counters: { adrenaline: 2, armor: 2 }, zone: "productionZone" } }],
  114: [{ template: "statusOnKilledBy", params: { status: "burn", amount: 3 } }],
  115: [{ template: "transformIntoBoard", params: {} }],
  116: [{ template: "ammoCraftBonus", params: { amount: 1 } }],
  117: [{ template: "boostOnAnyTransform", params: { targets: "self", stats: { attack: 2, health: 2 } } }],
  118: [{ template: "allyAura", params: { targets: ["Kentriodon"], attack: 2, health: 3 } }],
  119: [
        { template: "armorToAttackBeforeAttack", params: { temporary: false } },
        { template: "statusOnHit", params: { status: "bleed", amount: 4, condition: "armorConverted" } }
  ],
  120: [{ template: "randomProductionBoost", params: { amount: 2 } }],
  121: [{ template: "transformOnAllyDeath", params: { into: "Rhyniognatha Desarrollada", cost: { egg: 1 } } }],
  122: [
        { template: "boostOnTransform", params: { health: 2, counters: { armor: 3 } } },
        { template: "summonOnAllyDeath", params: { creature: "Rhyniognatha", cost: { egg: 2 }, oncePerRound: true } }
  ],
  123: [
        { template: "boostOnCombatEnd", params: { targets: "self", stats: { health: 1 } } },
        { template: "transformOnHealth", params: { into: "Ambystoma Mayor", atLeast: 10 } }
  ],
  124: [
        { template: "healAllyOnDamage", params: { cost: 1, heal: 3, perRound: 2 } },
        { template: "transformOnHealth", params: { into: "Ambystoma", atMost: 5 } }
  ],
  125: [{ template: "transformIntoFront", params: {} }],
  126: [{ template: "statusDiagonalBeforeAttack", params: { status: "freeze", condition: "oddRound" } }],
  127: [{ template: "statusEnemiesForCostBeforeAttack", params: { status: "bleed", amount: 3, cost: { egg: 3 }, zone: "battlefield", condition: "willAttack" } }],

  //Ejemplos de Status
  //  99: [{ template: "statusOnHit", params: { status: "burn", amount: 3 } }],   // "Aplica 3 Quemadura al objetivo"
  //  98: [{ template: "statusOnHit", params: { status: "stun" } }],

  //Ejemplo de aumento +1 a categoría específica.
//   11: [{ template: "boostOnDeath", params: { targets: "allies", targetZone: "any", targetType: "Acuático", stats: { attack: 1, health: 1 } } }],

//Ejemplo de aumento de daño a misma rareza.
//  47: [{ template: "damageDealt",  params: { percent: 50,  condition: "sameRarity" } }],

  //Ejemplo de bloqueo de daño sobrante
  //  99: [{ template: "blockOverkill", params: {} }],

  //Ejemplo de aturdir si es carnívoro
  //6: [{ template: "statusOnHit", params: { status: "stun", condition: "isCarnivore" } }],

  //Ejemplo de reducción de daño porcentual
  //29: [{ template: "damageTaken",  params: { percent: 10 } }],

  //Ejemplo de gastar adrenalina para aplicar status
  //98: [{ template: "statusForCounterBeforeAttack", params: { status: "stun", counter: "adrenaline", cost: 3 } }],
};

// Habilidades "continuas" de una criatura: las suyas + las que le da el Terreno activo.
// Las consultan las pasivas, las auras, la inmunidad y la producción.
function abilitiesOf(creature, owner) {

    const own = CREATURE_ABILITIES[creature.abilityID] ?? [];
    const terrain = owner?.terrain
        ? (TERRAIN_EFFECTS[owner.terrain.id] ?? [])
        : [];

    return terrain.length > 0 ? [...own, ...terrain] : own;
}

// Efectos de Terreno de un momento concreto (por ejemplo "onCombatStart") sobre una criatura.
// Los eventos salen con trigger "terrain" y source = la carta de Terreno.
export function triggerTerrain(creature, trigger, ctx) {

    const terrain = ctx.owner?.terrain;
    const events = [];

    if (!terrain) {
        return events;
    }

    for (const ability of TERRAIN_EFFECTS[terrain.id] ?? []) {

        const template = TEMPLATES[ability.template];

        if (!template || template.trigger !== trigger) {
            continue;
        }

        const result = template.run({ ...ctx, creature }, ability.params);

        if (result) {
            events.push(
                ...[result].flat().map(event => ({ ...event, trigger: "terrain", source: terrain }))
            );
        }
    }

    return events;
}

// ---------------------------------------------------------
// 3. DISPARADOR: ejecuta las habilidades de una criatura
//    que correspondan al evento indicado.
// ---------------------------------------------------------
export function triggerAbilities(creature, trigger, ctx) {

    const events = [];

    for (const ability of CREATURE_ABILITIES[creature.abilityID] ?? []) {

        const template = TEMPLATES[ability.template];

        if (!template || template.trigger !== trigger) {
            continue;
        }

        const event = template.run({ ...ctx, creature }, ability.params);

        if (event) {
            events.push(...[event].flat());   // acepta un evento o una lista
        }
    }

    return events;
}

// Suma lo que aportan las habilidades pasivas de una criatura para un gancho.
function sumPassiveHook(creature, hook, ctx) {

    let total = 0;

    for (const ability of abilitiesOf(creature, ctx?.owner)) {

        const template = TEMPLATES[ability.template];

        if (template?.[hook]) {
            total += template[hook]({ ...ctx, creature }, ability.params);
        }
    }

    return total;
}

// Suma lo que aportan las auras de "source" sobre "target".
function getAuraBonus(source, target, owner) {

    const total = { attack: 0, health: 0 };

    for (const ability of abilitiesOf(source, owner)) {

        const bonus = TEMPLATES[ability.template]?.aura?.(
            { creature: source, target, owner },
            ability.params
        );

        if (bonus) {
            total.attack += bonus.attack;
            total.health += bonus.health;
        }
    }

    return total;
}

// Recalcula las auras del tablero de un jugador y aplica solo la diferencia.
// "cause" es la criatura que provocó el cambio (por ejemplo, la que cayó).
function refreshOwnAuras(owner, cause = null) {

    // Carril de cada criatura: lo necesitan las habilidades que actúan cuando ya no está en el tablero.
    for (const zone of [owner.battlefield, owner.productionZone]) {
        zone.forEach((card, lane) => {
            if (card) {
                card.lane = lane;
            }
        });
    }

    const events = [];
    const board = [...owner.battlefield, ...owner.productionZone].filter(Boolean);

    for (const target of board) {

        // Las que ya van a caer no se tocan.
        if (Number(target.health) <= 0) {
            continue;
        }

        // Lo que debería tener según las criaturas que hay ahora en el tablero.
        const desired = { attack: 0, health: 0 };

        // Sangrado: el aura no puede subirle la Salud (sí quitársela). Cuando se cura,
        // el siguiente refreshAuras le da lo que le faltó.
        // if (hasStatus(target, "bleed") && desired.health > getBonuses(target).aura.health) {
        //     desired.health = getBonuses(target).aura.health;
        // }

        for (const source of board) {
            const bonus = getAuraBonus(source, target, owner);
            desired.attack += bonus.attack;
            desired.health += bonus.health;
        }

        // Sangrado: el aura no puede subirle la Salud (sí quitársela).
        if (healthBlocked(target) && desired.health > getBonuses(target).aura.health) {
            desired.health = getBonuses(target).aura.health;
        }

        // Lo que ya tiene aplicado de antes.
        // Lo que ya tiene aplicado de antes.
        const bonuses = getBonuses(target);
        const applied = bonuses.aura;

        const deltaAttack = desired.attack - applied.attack;
        const deltaHealth = desired.health - applied.health;

        if (!deltaAttack && !deltaHealth) {
            continue;
        }

        const changes = {};

        if (deltaAttack) {
            target.attack = Number(target.attack) + deltaAttack;
            changes.attack = deltaAttack;
        }

        if (deltaHealth) {

            const before = Number(target.health);

            // Sube: gana el bono completo. Baja: se resta lo que daba el aura,
            // sin bajar del piso; si ya estaba en el piso o por debajo, no cambia.
            const floor = healthFloor(target, desired.health);

            const after = deltaHealth > 0
                ? before + deltaHealth
                : before <= floor
                    ? before
                    : Math.max(before + deltaHealth, floor);   // deltaHealth es negativo

            target.health = after;

            if (after !== before) {
                changes.health = after - before;
            }
        }

        bonuses.aura = desired;

        if (Object.keys(changes).length > 0) {
            events.push({
                type: "stats",
                trigger: "aura",
                playerId: owner.id,
                creature: target,
                cause,
                changes
            });
        }
    }

    return events;
}

// Refresca el tablero de "owner" y el del rival (hay auras que miran al contrario).
export function refreshAuras(owner, cause = null) {

    const rival = rivalOf(owner);

    return [
        ...refreshOwnAuras(owner, cause),
        ...(rival ? refreshOwnAuras(rival, cause) : [])
    ];
}

export const getAttackBonus = (creature, ctx) =>
    sumPassiveHook(creature, "modifyAttack", ctx);

export const getHealthBonus = (creature, ctx) => {

    const bonus = sumPassiveHook(creature, "modifyHealth", ctx);

    // Sangrado: los bonos positivos no cuentan.
    return healthBlocked(creature) ? Math.min(0, bonus) : bonus;
};

export const getProductionBonus = (creature, ctx) =>
    sumPassiveHook(creature, "modifyProduction", ctx);

export const getDamageDealtPercent = (creature, ctx) =>
    sumPassiveHook(creature, "modifyDamageDealt", ctx);

export const getDamageTakenPercent = (creature, ctx) =>
    sumPassiveHook(creature, "modifyDamageTaken", ctx);

export const getAllyFlatReduction = (creature, ctx) =>
    sumPassiveHook(creature, "modifyAllyDamageFlat", ctx);

export const getDamageTakenFlat = (creature, ctx) =>
    sumPassiveHook(creature, "modifyDamageTakenFlat", ctx);

export const getReflectDamage = (creature, ctx) =>
    sumPassiveHook(creature, "modifyReflectDamage", ctx);

export const ignoresBattlefield = (creature, ctx) =>
    sumPassiveHook(creature, "modifyIgnoreBattlefield", ctx) > 0;

export const hasAbilityTemplate = (creature, name) =>
    (CREATURE_ABILITIES[creature.abilityID] ?? []).some(ability => ability.template === name);

export const blocksOverkill = (creature, ctx) =>
    sumPassiveHook(creature, "modifyBlockOverkill", ctx) > 0;

// Params de una habilidad de la criatura (por ejemplo, cuántas cartas roba la 68).
export const getAbilityParams = (creature, templateName) =>
    (CREATURE_ABILITIES[creature.abilityID] ?? [])
        .find(ability => ability.template === templateName)?.params ?? {};

export const getResourceProductionBonus = (creature, ctx) =>
    sumPassiveHook(creature, "modifyResourceProduction", ctx);

export const getGrantedProduction = (creature, ctx) =>
    sumPassiveHook(creature, "modifyGrantedProduction", ctx);

export const ignoresDefenses = (creature, ctx) =>
    sumPassiveHook(creature, "modifyIgnoreDefenses", ctx) > 0;

export const ignoresArmor = (creature, ctx) =>
    sumPassiveHook(creature, "modifyIgnoreArmor", ctx) > 0;

export const huntsCorners = (creature, ctx) =>
    sumPassiveHook(creature, "modifyCornerHunter", ctx) > 0;

// ID 112: el Sangrado no le impide ganar Salud y, al tickear, se la suma.
export const bleedHeals = (creature, ctx) => sumPassiveHook(creature, "modifyBleedHeals", ctx) > 0;

// ¿El Sangrado le impide ganar Salud ahora mismo?
export const healthBlocked = (creature) => hasStatus(creature, "bleed") && !bleedHeals(creature);

// ID 111: su golpe se reparte entre el objetivo y la carta de detrás (o el jugador).
export const splitsDamage = (creature, ctx) => sumPassiveHook(creature, "modifySplitDamage", ctx) > 0;

// Munición extra por criatura con ID 116 en el tablero de "owner".
export const getAmmoCraftBonus = (owner) =>
    [...owner.battlefield, ...owner.productionZone]
        .filter(card => card && Number(card.health) > 0)
        .reduce((sum, card) => sum + sumPassiveHook(card, "modifyAmmoCraft", { owner }), 0);