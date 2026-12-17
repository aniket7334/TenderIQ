"use strict";
/**
 * The tender reader's own thread (17 Dec 2026) — see readTender() in tenderReader.service.js. Each message asks for one
 * tender to be read; the answer is the reading (plain JSON). Progress messages are sent by the reader itself.
 */
const { parentPort } = require('worker_threads');
const reader = require('../services/tenderReader.service');

parentPort.on('message', async ({ job, tenderId, opts, task, payload }) => {
    try {
        // GeM's bid document: read and parsed here too (0.3 s of the main thread each on a fast computer)
        if (task === 'parseGemBidPdf') {
            const r = await require('../services/tenderDocuments.service').parseGemBidPdfHere(Buffer.from(payload));
            parentPort.postMessage({ job, ok: true, result: r });
            return;
        }
        const result = await reader.readTenderHere(tenderId, opts || {});
        parentPort.postMessage({ job, ok: true, result: result ? JSON.parse(JSON.stringify(result)) : null });
    } catch (e) {
        parentPort.postMessage({ job, ok: false, error: e && e.message ? e.message : String(e) });
    }
});
