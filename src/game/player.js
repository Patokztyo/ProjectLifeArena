export function createPlayer(id) {
    return {
        name: "",
        id: id,
        health: 25,
        damage: 0,
        turn: 0,

        resources: {
            //Materiales
            wood: 5,
            stone: 5,
            hide: 5,
            metal: 0,
            polymer: 0,
            berry: 2,
            meat: 2,
            egg: 0,

            // Munición
            tranquilizerArrow: 0,
            tranquilizerDart: 0,

            // Consumibles
            medicine: 0,
            vegetableCake: 0,
            meatCake: 0,
        },

        production: {
            wood: 0,
            stone: 0,
            hide: 0,
            metal: 0,
            polymer: 0,
            berry: 0,
            meat: 0,
            egg: 0,
        },

        deck: [],
        hand: [],

        battlefield: [null, null, null],
        productionZone: [null, null, null],
        graveyard: [],

        terrain: null,
        event: null,

        toolbelt: [],
        tamingSlot: null,
        tamingTargets: [null, null],

        // Gasolina
        gasoline: 5,

        hasAttackedThisTurn: false,
        hasPlacedCreature: false,
        freeCommonUsed: false,
        hasMovedCreature: false,
        extraDraws: 0,
        lastTamingItemName: null,
    };
}