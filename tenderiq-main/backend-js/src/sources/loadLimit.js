"use strict";
/**
 * How many live portal lists may be read at the same time (all regions together).
 *
 * Every portal list read at once (20-odd European portals, Portugal's ~66 MB JSON, SAM.gov's
 * ~220 MB CSV stream, Estonia's monthly XML, the Middle East, South America …) peaked at ~830 MB
 * on a server start — more than Render's free plan has (512 MB): the server crashed while starting
 * and could not wake. On Render (it sets RENDER=true) 2 lists are read at a time, locally 4;
 * LIVE_LOAD_CONCURRENCY overrides both. Portals marked `light` (slow but small pages: Brazil's
 * PNCP, the ePPS portals, Sweden, SIMAP) are not held back, so a one-hour read never blocks the
 * others.
 */
const LIMIT = Math.max(1, Number(process.env.LIVE_LOAD_CONCURRENCY) || (process.env.RENDER ? 2 : 4));
let running = 0;
const waiting = [];

function next() {
    while (running < LIMIT && waiting.length) {
        const { fn, resolve, reject } = waiting.shift();
        running++;
        Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; next(); });
    }
}

/** held = wait for a free slot (all but `light` portals); resolves / rejects like fn(). */
function limited(held, fn) {
    if (!held) return Promise.resolve().then(fn);
    return new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

module.exports = { limited, LIMIT };
