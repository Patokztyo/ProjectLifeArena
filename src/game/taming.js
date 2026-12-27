import { spendResource } from "./resources.js";

// Alimentos que acepta cada dieta.
// 0 = Herbívoro, 1 = Carnívoro, 2 = Omnívoro, 3 = Ovívoro.
const DIET_FOODS = {
    0: ["berry"],
    1: ["meat"],
    2: ["berry", "meat"],
    3: ["egg"]
};

const FOOD_NAMES = {
    berry: "Bayas",
    meat: "Carne",
    egg: "Huevo"
};

// Munición que consume cada herramienta de domesticación por uso.
// Las herramientas que no aparecen aquí no necesitan munición.
// Los nombres deben coincidir exactamente con craftingData.csv.
const TOOL_AMMO = {
    "Arco": "tranquilizerArrow",
    "Ballesta": "tranquilizerArrow",
    "Rifle Largo": "tranquilizerDart"
};

const AMMO_NAMES = {
    tranquilizerArrow: "Flecha Tranquilizante",
    tranquilizerDart: "Dardo Tranquilizante"
};

// Cantidad de comida necesaria para terminar de domesticar.
// Cámbiala aquí si quieres que dependa de la rareza u otro valor.
export function getFeedingCost(creature) {
    return 1;
}

// Texto con los alimentos que acepta la criatura ("Bayas o Carne").
export function getDietFoodText(creature) {
    const foods = DIET_FOODS[creature.diet] ?? [];
    return foods.map(food => FOOD_NAMES[food]).join(" o ");
}

// Munición que necesita una herramienta (o null si no usa).
export function getToolAmmo(tool) {
    const resource = TOOL_AMMO[tool?.name];

    if (!resource) {
        return null;
    }

    return {
        resource,
        name: AMMO_NAMES[resource]
    };
}

// Quitar las marcas de domesticación cuando la criatura entra al tablero.
export function clearTamingState(creature) {
    delete creature.torporProgress;
    delete creature.isAsleep;
    delete creature.isTamed;
}

// Paso 1: dormir a la criatura con la herramienta del
// Espacio de Domesticación.
//
// Cada uso gasta 1 de durabilidad (y 1 de munición si la herramienta
// la necesita) y aplica item.damage de Dormir.
// Solo se gasta lo necesario para alcanzar creature.torpor.
// El progreso se guarda en creature.torporProgress.
export function applyTorpor(player, creature) {

    const requiredTorpor = Math.max(0, Number(creature.torpor) || 0);
    const currentProgress = Math.max(0, Number(creature.torporProgress) || 0);
    const missingTorpor = Math.max(0, requiredTorpor - currentProgress);

    // Criaturas sin Dormir pendiente no necesitan herramienta.
    if (missingTorpor === 0) {
        creature.torporProgress = requiredTorpor;
        creature.isAsleep = true;

        return {
            success: true,
            asleep: true,
            usesSpent: 0,
            torporAdded: 0,
            torporProgress: requiredTorpor,
            requiredTorpor,
            toolBroke: false,
            tool: null,
            ammo: null,
            ammoSpent: 0,
            outOfAmmo: false
        };
    }

    const tool = player.tamingSlot;

    if (!tool) {
        return {
            success: false,
            message: "Necesitas una herramienta en el Espacio de Domesticación para dormir a la criatura"
        };
    }

    const torporPerUse = Number(tool.damage) || 0;

    if (torporPerUse <= 0) {
        return {
            success: false,
            // message: `${tool.name} no puede dormir criaturas.`
        };
    }

    // Comprobar la munición antes de gastar nada.
    const ammo = getToolAmmo(tool);

    const availableAmmo = ammo
        ? (player.resources[ammo.resource] ?? 0)
        : Infinity;

    if (ammo && availableAmmo <= 0) {
        return {
            success: false,
            message: `${tool.name} necesita ${ammo.name} para usarse`
        };
    }

    // Usos necesarios para completar el Dormir.
    const usesNeeded = Math.ceil(missingTorpor / torporPerUse);

    // Una herramienta sin durabilidad definida se considera ilimitada.
    const hasDurability = tool.remainingDurability != null;

    const availableDurability = hasDurability
        ? tool.remainingDurability
        : Infinity;

    // El límite es lo que se acabe primero: durabilidad o munición.
    const usesSpent = Math.min(
        usesNeeded,
        availableDurability,
        availableAmmo
    );

    const torporAdded = Math.min(missingTorpor, usesSpent * torporPerUse);
    const torporProgress = currentProgress + torporAdded;

    creature.torporProgress = torporProgress;

    // Gastar la munición utilizada.
    if (ammo) {
        spendResource(player, ammo.resource, usesSpent);
    }

    // Gastar la durabilidad utilizada.
    let toolBroke = false;

    if (hasDurability) {
        tool.remainingDurability -= usesSpent;

        if (tool.remainingDurability <= 0) {
            player.tamingSlot = null;
            toolBroke = true;
        }
    }

    const asleep = torporProgress >= requiredTorpor;

    if (asleep) {
        creature.isAsleep = true;
    }

    const outOfAmmo =
        ammo !== null &&
        !asleep &&
        (player.resources[ammo.resource] ?? 0) <= 0;

    return {
        success: true,
        asleep,
        usesSpent,
        torporAdded,
        torporProgress,
        requiredTorpor,
        toolBroke,
        tool,
        ammo,
        ammoSpent: ammo ? usesSpent : 0,
        outOfAmmo
    };
}

// Texto con lo que se gastó y lo que se rompió al dormir.
function describeTorpor(torpor) {

    if (!torpor) {
        return "";
    }

    let text = "";

    if (torpor.ammoSpent > 0) {
        text += ` Usaste ${torpor.ammoSpent} de ${torpor.ammo.name}.`;
    }

    if (torpor.toolBroke) {
        text += ` ${torpor.tool.name} se rompió.`;
    }

    return text;
}

// Paso 2: alimentar a la criatura dormida según su dieta.
// Los omnívoros comen del alimento que el jugador tenga en mayor cantidad.
export function feedCreature(player, creature) {

    const foods = DIET_FOODS[creature.diet];

    if (!foods) {
        return {
            success: false,
            message: `${creature.name} tiene una dieta desconocida`
        };
    }

    const cost = getFeedingCost(creature);

    const availableFoods = foods
        .filter(food => (player.resources[food] ?? 0) >= cost)
        .sort((a, b) =>
            (player.resources[b] ?? 0) - (player.resources[a] ?? 0)
        );

    if (availableFoods.length === 0) {
        return {
            success: false,
            message: `Necesita ${cost} de ${getDietFoodText(creature)} para domesticarse`
        };
    }

    const food = availableFoods[0];

    spendResource(player, food, cost);

    return {
        success: true,
        food,
        foodName: FOOD_NAMES[food],
        amount: cost
    };
}

// Avanzar la domesticación todo lo posible:
// primero dormir y después alimentar.
//
// stage:
//   "sleeping" -> aún falta Dormir (se necesita otra herramienta o munición).
//   "hungry"   -> ya está dormida, pero falta comida.
//   "tamed"    -> domesticada, lista para colocarse en el tablero.
export function advanceTaming(player, creature) {

    let torpor = null;

    if (!creature.isAsleep) {

        torpor = applyTorpor(player, creature);

        if (!torpor.success) {
            return torpor;
        }

        if (!torpor.asleep) {

            // Indicar qué hace falta para continuar.
            let nextStep;

            if (torpor.toolBroke && torpor.outOfAmmo) {
                nextStep = ` Fabrica otra herramienta de domesticación y más ${torpor.ammo.name} para continuar.`;
            } else if (torpor.outOfAmmo) {
                nextStep = ` Fabrica más ${torpor.ammo.name} para continuar.`;
            } else {
                nextStep = " Fabrica otra herramienta de domesticación para continuar.";
            }

            return {
                success: true,
                stage: "sleeping",
                torpor,
                message:
                    `${creature.name}: Inconsciencia ${torpor.torporProgress}/${torpor.requiredTorpor}.` +
                    describeTorpor(torpor) +
                    nextStep
            };
        }
    }

    const spentText = describeTorpor(torpor);

    const feeding = feedCreature(player, creature);

    if (!feeding.success) {
        return {
            success: true,
            stage: "hungry",
            torpor,
            feeding,
            message: `${creature.name} está dormido.${spentText} ${feeding.message}`
        };
    }

    creature.isTamed = true;

    return {
        success: true,
        stage: "tamed",
        torpor,
        feeding,
        // message:
        //     `${creature.name} comió ${feeding.amount} de ${feeding.foodName} y fue domesticado` +
        //     `${spentText} Colócalo en el Campo de Batalla o en la Zona de Producción`
    };
}