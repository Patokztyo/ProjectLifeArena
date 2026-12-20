// Límites individuales de cada recurso.
export const RESOURCE_LIMITS = {
  // Recursos de fabricación.
  wood: 50,
  stone: 50,
  hide: 50,
  metal: 50,
  polymer: 50,
  berry: 50,
  meat: 50,
  egg: 50,

  // Munición tranquilizante.
  tranquilizerArrow: 40,
  tranquilizerDart: 40,

  // Consumibles.
  medicine: 5,
  vegetableCake: 5,
  meatCake: 5
};

export const GASOLINE_LIMIT = 5;

// Añade recursos sin superar su límite.
export function addResource(player, resourceName, amount) {
  const currentAmount = player.resources[resourceName] ?? 0;
  const limit = RESOURCE_LIMITS[resourceName];

  if (limit === undefined) {
    return {
      success: false,
      message: `No existe un límite definido para ${resourceName}.`,
      amountAdded: 0
    };
  }

  const amountToAdd = Math.min(amount, limit - currentAmount);

  player.resources[resourceName] = currentAmount + amountToAdd;

  return {
    success: true,
    amountAdded: amountToAdd
  };
}

// Comprueba si el jugador tiene suficientes recursos.
export function hasEnoughResources(player, cost) {
  return Object.entries(cost).every(([resourceName, amount]) => {
    return (player.resources[resourceName] ?? 0) >= amount;
  });
}

// Descuenta los recursos necesarios.
export function spendResource(player, resourceName, amount) {
  const currentAmount = player.resources[resourceName] ?? 0;

  if (currentAmount < amount) {
    return false;
  }

  player.resources[resourceName] = currentAmount - amount;
  return true;
}

// Descuenta todos los materiales de una receta.
export function spendResources(player, cost) {
  if (!hasEnoughResources(player, cost)) {
    return false;
  }

  for (const [resourceName, amount] of Object.entries(cost)) {
    spendResource(player, resourceName, amount);
  }

  return true;
}