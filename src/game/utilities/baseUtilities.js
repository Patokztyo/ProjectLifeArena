export function setUtilities(
    name,
    rarity,
    type,
    duration,
    cost,
    effect,
    id
) {
    return {
        name,
        rarity,
        type,
        duration,
        actualDuration: duration,
        cost,
        effect,
        id,
        isUtility: true
    };
}