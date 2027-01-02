// ---------------------------------------------------------
// ESTADOS ALTERADOS: Quemadura, Veneno, Aturdimiento y Congelación.
//
// Cada criatura guarda sus estados en creature.statuses:
//   burn:   daño pendiente (se cobra al terminar el combate y se va)
//   poison: contador (1 de daño por ronda, baja 1 cada vez)
//   stun:   rondas de combate que le faltan (1 o 2, ver applyStatus)
//   freeze: true / false (solo se va al recibir daño)
//
// Este archivo no importa nada del juego: solo cambia los datos de la carta
// y devuelve EVENTOS ({ type: "status", ... }) que la interfaz podrá animar.
// ---------------------------------------------------------

export const STATUS_RULES = {
    burn:   { label: "Quemadura",    immuneHabitats: ["Desierto", "Océano"] },
    bleed:  { label: "Sangrado",     immuneHabitats: ["Montaña", "Playa"] },
    poison: { label: "Veneno",       immuneHabitats: ["Pantano", "Jungla"] },
    stun:   { label: "Aturdimiento", immuneHabitats: ["Río", "Secuoyas"] },
    freeze: { label: "Congelación",  immuneHabitats: ["Tundra", "Glaciar"] }
};

export function getStatuses(creature) {
    creature.statuses ??= { burn: 0, poison: 0, bleed: 0, stun: 0, freeze: false };
    return creature.statuses;
}

// Al salir del tablero la carta queda limpia.
export function clearStatuses(creature) {
    creature.statuses = null;
}

// ---------- Consultas ----------

export const hasStatus = (creature, status) => Boolean(creature.statuses?.[status]);
export const isStunned = (creature) => hasStatus(creature, "stun");
export const isFrozen  = (creature) => hasStatus(creature, "freeze");
export const isBleeding = (creature) => hasStatus(creature, "bleed");

// Atacar y defenderse (contraataque, daño devuelto) exige no estar
// aturdida ni congelada. Producir recursos solo lo bloquea el aturdimiento.
export const canAct = (creature) => !isStunned(creature) && !isFrozen(creature);

export function isImmuneTo(creature, status) {
    return STATUS_RULES[status]?.immuneHabitats.includes(creature.habitat) ?? false;
}

// Estado al que un hábitat da inmunidad ("burn", "poison"...), o null si no da ninguna.
export function habitatImmunity(habitat) {
    return Object.keys(STATUS_RULES).find(
        status => STATUS_RULES[status].immuneHabitats.includes(habitat)
    ) ?? null;
}

// ---------- Aplicar y quitar ----------

function statusEvent(action, status, creature, owner, extra = {}) {
    return { type: "status", action, status, creature, playerId: owner?.id ?? null, ...extra };
}

// Aplica un estado. Devuelve un evento, o null si no se pudo aplicar.
//   amount:       quemadura/veneno -> la cantidad que pide la habilidad
//                 (en aturdimiento y congelación no se usa)
//   duringCombat: aturdimiento. Si se aplica durante la secuencia de combate
//                 dura el resto de la ronda y la siguiente (valor 2); si se
//                 aplica antes (turno del jugador) o después, solo el próximo
//                 combate (valor 1).
export function applyStatus(creature, status, amount = 1, { owner = null, source = null, duringCombat = false, immune = false } = {}) {

    if (!STATUS_RULES[status]) {
        console.warn(`Estado desconocido: ${status}`);
        return null;
    }

    if (!creature || Number(creature.health) <= 0) {
        return null;
    }

    const extra = { source };

    // Inmune por su hábitat o porque una aliada (ID 67) protege al equipo.
    if (immune || isImmuneTo(creature, status)) {
        const reason = isImmuneTo(creature, status) ? "habitat" : "team";
        return statusEvent("immune", status, creature, owner, { amount: 0, reason, ...extra });
    }

    const statuses = getStatuses(creature);

    if (status === "burn" || status === "poison" || status === "bleed") {

        const value = Math.floor(Number(amount));

        if (!(value > 0)) {
            return null;
        }

        // Aplicarlo otra vez suma al contador.
        statuses[status] = (statuses[status] || 0) + value;

        return statusEvent("apply", status, creature, owner, { amount: value, total: statuses[status], ...extra });
    }

    if (status === "stun") {

        statuses.stun = Math.max(statuses.stun, duringCombat ? 2 : 1);

        return statusEvent("apply", status, creature, owner, { amount: 1, total: statuses.stun, ...extra });
    }

    // freeze
    statuses.freeze = true;

    return statusEvent("apply", status, creature, owner, { amount: 1, total: 1, ...extra });
}

// Quita un estado (para habilidades que curen). Devuelve el evento o null.
export function removeStatus(creature, status, owner = null) {

    if (!hasStatus(creature, status)) {
        return null;
    }

    creature.statuses[status] = status === "freeze" ? false : 0;

    return statusEvent("remove", status, creature, owner, { amount: 0 });
}

// ---------- Fin del combate ----------

// Cobra y avanza los estados de una criatura al terminar la secuencia de combate.
//   thawedByCombat: estaba congelada al empezar el combate y recibió daño directo en él.
// Cambia la Salud de la carta pero NO la retira: eso lo decide quien la llama.
export function advanceStatuses(creature, owner, { thawedByCombat = false, bleedHeals = false } = {}) {

    const statuses = creature.statuses;

    if (!statuses) {
        return [];
    }

    const events = [];
    let tookDamage = thawedByCombat;

    // Quemadura: todo el daño de golpe y se va.
    if (statuses.burn > 0) {

        const damage = statuses.burn;

        creature.health = Number(creature.health) - damage;
        statuses.burn = 0;
        // tookDamage = true;

        events.push(statusEvent("tick", "burn", creature, owner, { amount: damage, remaining: 0 }));
        events.push(statusEvent("remove", "burn", creature, owner, { amount: 0 }));
    }

    // Veneno: hasta 3 + valor de rareza como daño por ronda; se va al llegar a 0.
    if (statuses.poison > 0) {


        let poisonDamage = 1;
        let poisonRarityMultiplierDamage = Math.ceil(Number(creature.rarity) / 2);

        if(statuses.poison > 3) {
            poisonDamage = 3 + poisonRarityMultiplierDamage;
        } else {
            poisonDamage = statuses.poison + poisonRarityMultiplierDamage;
        }


        creature.health = Number(creature.health) - poisonDamage;
        statuses.poison -= 1;
        // tookDamage = true;

        events.push(statusEvent("tick", "poison", creature, owner, { amount: poisonDamage, remaining: statuses.poison }));

        if (statuses.poison === 0) {
            events.push(statusEvent("remove", "poison", creature, owner, { amount: 0 }));
        }
    }

    // Sangrado: siempre 1 de daño por ronda; el contador baja 1 y se va al llegar a 0.
    if (statuses.bleed > 0) {

        if (bleedHeals) {
            // ID 112: el Sangrado le suma Salud (y no la descongela).
            creature.health = Number(creature.health) + 1;
            statuses.bleed -= 1;
            events.push(statusEvent("tick", "bleed", creature, owner, { amount: 1, remaining: statuses.bleed, heal: true }));
        } else {
            creature.health = Number(creature.health) - 1;
            statuses.bleed -= 1;
            // tookDamage = true;
            events.push(statusEvent("tick", "bleed", creature, owner, { amount: 1, remaining: statuses.bleed }));
        }

        if (statuses.bleed === 0) {
            events.push(statusEvent("remove", "bleed", creature, owner, { amount: 0 }));
        }
    }

    // Aturdimiento: pasó una secuencia de combate.
    if (statuses.stun > 0) {

        statuses.stun -= 1;

        if (statuses.stun === 0) {
            events.push(statusEvent("remove", "stun", creature, owner, { amount: 0 }));
        }
    }

    // Congelación: solo se descongela con daño directo de combate (golpes, contraataques,
    // daño devuelto). Los estados (quemadura, veneno, sangrado) y las utilidades no la quitan.
    if (statuses.freeze && tookDamage) {

        statuses.freeze = false;

        events.push(statusEvent("remove", "freeze", creature, owner, { amount: 0, reason: "damage" }));
    }

    return events;
}