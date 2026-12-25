/**
 * The entry of `allowed` closest to `requested` in `order`, which lists every level, lowest first; at equal
 * distance the lower one wins. Entries that `order` does not have are skipped; undefined when none is left.
 */
export function nearestLevel<T extends string>(order: readonly T[], requested: T, allowed: readonly string[]): T | undefined {
    const distance = (level: T): number => Math.abs(order.indexOf(level) - order.indexOf(requested));
    let best: T | undefined;
    for (const level of order) {
        if (allowed.includes(level) && (best === undefined || distance(level) < distance(best))) best = level;
    }
    return best;
}
