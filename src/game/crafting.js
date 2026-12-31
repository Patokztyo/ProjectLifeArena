import { createToolInstance } from "./createToolInstance.js";
import {
  RESOURCE_LIMITS,
  hasEnoughResources,
  spendResources,
  addResource
} from "./resources.js";

const TOOLBELT_CAPACITY = 3;

// Relaciona los nombres de los objetos fabricables
// con sus respectivas claves en el inventario.
const CRAFTABLE_RESOURCES = {
  // Munición (Tipo 2).
  "Flecha Tranquilizante": "tranquilizerArrow",
  "Dardo Tranquilizante": "tranquilizerDart",

  // Consumibles (Tipo 3).
  "Medicamento": "medicine",
  "Pastel Vegetal": "vegetableCake",
  "Pastel de Carne": "meatCake"
};

export function craftItem(player, craftingItem, slotIndex = null, extraQuantity = 0) {

  // 1. Comprobar que el jugador tenga los materiales.
  if (!hasEnoughResources(player, craftingItem.cost)) {
    return {
      success: false,
      // message: "No tienes suficientes recursos para fabricar este objeto."
    };
  }

  switch (craftingItem.type) {

    // Herramientas normales.
    case 0: {
      const beltIsFull =
        player.toolbelt.length >= TOOLBELT_CAPACITY;

      // Solicitar una elección si el cinturón está lleno.
      if (beltIsFull && slotIndex === null) {
        return {
          success: false,
          requiresSlotChoice: true,
          // message: "El Cinturón de Herramientas está lleno. Elige qué herramienta deseas reemplazar."
        };
      }

      // Validar el espacio seleccionado.
      if (beltIsFull) {
        if (
          !Number.isInteger(slotIndex) ||
          slotIndex < 0 ||
          slotIndex >= player.toolbelt.length
        ) {
          return {
            success: false,
            // message: "El espacio seleccionado no es válido."
          };
        }
      }

      // Cobrar los materiales.
      spendResources(player, craftingItem.cost);

      const newTool = createToolInstance(craftingItem);

      if (beltIsFull) {
        const replacedTool = player.toolbelt[slotIndex];
        player.toolbelt[slotIndex] = newTool;

        return {
          success: true,
          // message: `${craftingItem.name} fabricado. Reemplazaste ${replacedTool.name}.`
        };
      }

      player.toolbelt.push(newTool);

      return {
        success: true,
        // message: `${craftingItem.name} fabricado y añadido al Cinturón de Herramientas.`
      };
    }

    // Herramientas de domesticación.
    case 1: {
      spendResources(player, craftingItem.cost);

      const replacedTool = player.tamingSlot;
      player.tamingSlot = createToolInstance(craftingItem);
      // Recordar la herramienta para poder fabricarla de nuevo.
      player.lastTamingItemName = craftingItem.name;

      return {
        success: true,
        // message: replacedTool
        //   ? `${craftingItem.name} fabricado. Reemplazaste ${replacedTool.name}.`
        //   : `${craftingItem.name} fabricado y equipado en el Espacio de Domesticación.`
      };
    }

    // Munición y consumibles.
    case 2:
    case 3: {
      const resourceName = CRAFTABLE_RESOURCES[craftingItem.name];

      if (!resourceName) {
        return {
          success: false,
          message: "No se reconoce el recurso que produce este objeto."
        };
      }

      const currentAmount = player.resources[resourceName] ?? 0;
      const resourceLimit = RESOURCE_LIMITS[resourceName];

      if (resourceLimit === undefined) {
        return {
          success: false,
          message: "Este recurso no tiene un límite definido."
        };
      }

      // No permitir fabricar si el inventario ya está lleno.
      if (currentAmount >= resourceLimit) {
        return {
          success: false,
          // message: `Ya tienes la cantidad máxima de ${craftingItem.name}.`
        };
      }

      // Cantidad producida por la receta.
      const quantity = (Number(craftingItem.quantity) || 1) + extraQuantity;

      // Calcular cuánto espacio queda.
      const availableSpace = resourceLimit - currentAmount;

      // No añadir más de lo que permite el límite.
      const amountToAdd = Math.min(quantity, availableSpace);

      // Cobrar la receta completa.
      spendResources(player, craftingItem.cost);

      // Añadir la munición o el consumible.
      addResource(player, resourceName, amountToAdd);

      return {
        success: true,
        // message: `Fabricaste ${craftingItem.name}. Recibiste ${amountToAdd} unidades.`,
        quantityAdded: amountToAdd
      };
    }

    default: {
      return {
        success: false,
        // message: "El tipo de objeto no es válido."
      };
    }
  }
}