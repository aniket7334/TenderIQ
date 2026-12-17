"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startScheduler = startScheduler;
const cron = require("node-cron");
const { scrapeAllSources, cleanupOldRuns, syncGem } = require("./scrapeTasks");

// How often to pull new bids from GeM (minutes). Each run only reads bids
// published since the previous one, so it is quick and light on GeM.
const GEM_SYNC_MINUTES = Math.min(59, Math.max(2, Number(process.env.GEM_SYNC_MINUTES) || 5));
const { checkUpcomingDeadlines, generateNewTenderAlerts } = require("./alertTasks");
const { extractAllPending } = require("./extractionTasks");

function startScheduler() {
    console.log('Starting task scheduler...');

    // Priority flag (dredging / marine / pipeline tenders first): create the
    // column if needed and compute flags right away (Render doesn't run migrate.js)
    require('../services/priority.service').initPriority();

    // Live sources (TED, Find a Tender, World Bank): background sync for the ones switched on
    // in Admin → Sources, each at its own interval (src/sources/index.js)
    require('../sources').init();

    // One tender, several sources: official-ID index, "also published on" links, one-time clean-ups
    require('../services/crossSource.service').ensureSchema().catch((e) => console.error('[Sources] cross-source setup failed:', e.message));

    // Sources TenderIQ adds itself (e.g. Mumbai Port Authority) — once per database
    require('./scrapeTasks').ensureBuiltInSources().catch((e) => console.error('[Sources] setup failed:', e.message));


    // Scrape all active sources every 1 hour to check for new tenders
    cron.schedule('0 * * * *', async () => {
        console.log('[Scheduler] Running hourly scrape for new tenders...');
        try {
            await scrapeAllSources();
            console.log('[Scheduler] Hourly scrape completed');
        }
        catch (err) {
            console.error('[Scheduler] Hourly scrape failed:', err);
        }
    });

    // Live GeM sync: new bids appear in the app within a few minutes
    cron.schedule(`*/${GEM_SYNC_MINUTES} * * * *`, () => {
        syncGem().catch((err) => console.error('[Scheduler] GeM sync failed:', err));
    });
    // Catch up right after start (e.g. when the free server wakes from sleep).
    // Nothing can be running yet in a fresh process, so any "running" run was
    // cut off by the restart — close it so it doesn't block this sync.
    setTimeout(async () => {
        try {
            const { pool } = require('../db');
            await pool.execute(
                "UPDATE scrape_runs SET status = 'failed', error_log = 'Interrupted (server restarted)', completed_at = NOW() WHERE status = 'running'"
            );
            // Look further back after a restart, to fill any gap while it was down
            await syncGem({ marginMinutes: 8 * 60, maxMinutes: 25 });
        }
        catch (err) {
            console.error('[Scheduler] Startup GeM sync failed:', err);
        }
    }, 15000);

    // New-tender alerts for users who switched them on (Alerts page)
    cron.schedule('*/15 * * * *', async () => {
        try {
            await generateNewTenderAlerts();
        }
        catch (err) {
            console.error('[Scheduler] New-tender alerts failed:', err);
        }
    });

    // Re-check every tender's priority flag hourly (covers tags edited elsewhere)
    cron.schedule('20 * * * *', () => {
        require('../services/priority.service').refreshPriority()
            .catch((err) => console.error('[Scheduler] Priority refresh failed:', err.message));
    });

    // EMD / estimated cost: only amounts the tender states — columns for where each came from and the
    // one-time removal of guessed amounts (services/amounts.service.js)
    require('../services/amounts.service').ensureColumns()
        .catch((e) => console.error('[Amounts] setup failed:', e.message));

    // Deadline extensions: columns + one-time marking of earlier ones, then re-check the GeM bids
    // the team follows every 2 hours (GeM's own sync only reads newly published bids)
    const deadlineWatch = require('../services/deadlineWatch.service');
    deadlineWatch.ensureSchema().catch((e) => console.error('[Deadlines] setup failed:', e.message));
    cron.schedule('40 */2 * * *', () => {
        deadlineWatch.watchGem().catch((err) => console.error('[Scheduler] GeM deadline watch failed:', err.message));
    });
    // Every GeM bid whose saved deadline just passed (last 3.5 h): an extended bid reappears instead of
    // staying hidden as closed. Every 3 hours at :50, about 80 GeM searches, 2 s apart.
    cron.schedule('50 */3 * * *', () => {
        deadlineWatch.watchGem({ mode: 'closed', hours: 3.5, limit: 400, delayMs: 2000 })
            .catch((err) => console.error('[Scheduler] GeM closed-bid sweep failed:', err.message));
    });
    // Nightly deep read (2:15 AM): every non-GeM source down to 20 pages (the hourly run reads 5),
    // so tenders far down long lists get their extensions, corrigenda and new files too.
    cron.schedule('15 2 * * *', () => {
        require('./scrapeTasks').deepReadAllSources()
            .catch((err) => console.error('[Scheduler] Nightly deep read failed:', err.message));
    });

    // Read open tenders' documents before anyone opens their Assessment (8 Dec 2026): 5 tenders every
    // 10 minutes, one at a time — starred, assessed and priority tenders first (tenderReader.service.js)
    const reader = require('../services/tenderReader.service');
    // (15 Dec 2026: every 5 minutes, was 10 — every portal's tenders, those with no other details first)
    // (READER_BATCH: tenders per 5 minutes, default 5 for the small free server — raise it on a bigger own server)
    const readerBatch = Math.max(1, Math.min(50, Number(process.env.READER_BATCH) || 5));
    cron.schedule('*/5 * * * *', () => {
        reader.warmUp({ limit: readerBatch }).catch((err) => console.error('[Reader] warm-up failed:', err.message));
    });
    setTimeout(() => reader.warmUp({ limit: 5 }).catch(() => {}), 90 * 1000);

    // Every open GeM bid's own document, read in the background (15 Dec 2026, user's request): EMD, estimated value,
    // ePBG, turnover, experience, validity, delivery place, documents required … — one bid at a time, about 6 s apart.
    // 16 Dec: continuous — checked every 2 minutes and keeps going while there is work (a run already going is not
    // doubled). At GeM's bot check it stops and waits 10, 20, 40, then 60 minutes; never answers it.
    const gemDocs = require('../services/tenderDocuments.service');
    cron.schedule('*/2 * * * *', () => {
        gemDocs.readGemBidsInBackground({ limit: 400 }).catch((err) => console.error('[GeM reader] failed:', err.message));
    });
    setTimeout(() => gemDocs.readGemBidsInBackground({ limit: 400 }).catch(() => {}), 2 * 60 * 1000);

    // Personal deadline alerts: Alerts-page entry when a tender enters its window and on its last day
    const reminders = require('../services/reminder.service');
    reminders.ensureTable().catch((e) => console.error('[Reminders] setup failed:', e.message));
    cron.schedule('5 * * * *', () => {
        reminders.checkReminders()
            .then((r) => { if (r.alerts) console.log(`[Reminders] ${r.alerts} deadline alert(s) sent`); })
            .catch((err) => console.error('[Scheduler] Deadline alerts failed:', err.message));
    });

    // Nightly data clean-up at 3:10 India time (dataRetention.service.js): old sign-ins, reset codes, wrong-password
    // records, old IP addresses in the activity log, old read alerts. Also 5 minutes after start — the free server
    // sleeps when idle and may miss the night run. (Security review, 15 Dec 2026)
    const retention = () => require('../services/dataRetention.service').run()
        .catch((err) => console.error('[Retention] clean-up failed:', err.message));
    cron.schedule('10 3 * * *', retention, { timezone: 'Asia/Kolkata' });
    // One entry per tender: merge open tenders two sources stored separately (crossSource.mergeDuplicates, 15 Dec 2026)
    cron.schedule('25 3 * * *', () => {
        require('../services/crossSource.service').mergeDuplicates()
            .catch((err) => console.error('[Sources] nightly duplicate merge failed:', err.message));
    }, { timezone: 'Asia/Kolkata' });
    setTimeout(retention, 5 * 60 * 1000).unref?.();

    // Daily email summary at 8:30 India time, for users who switched it on (dailyDigest.service.js)
    cron.schedule('30 8 * * *', () => {
        require('../services/dailyDigest.service').sendAll()
            .then((r) => { if (r.users) console.log(`[Digest] ${r.sent} of ${r.users} daily summaries sent`); })
            .catch((err) => console.error('[Scheduler] Daily summary failed:', err.message));
    }, { timezone: 'Asia/Kolkata' });

    // Check upcoming deadlines daily at 8 AM
    cron.schedule('0 8 * * *', async () => {
        console.log('[Scheduler] Checking upcoming deadlines...');
        try {
            await checkUpcomingDeadlines();
        }
        catch (err) {
            console.error('[Scheduler] Deadline check failed:', err);
        }
    });

    // Process pending extractions every 30 minutes
    cron.schedule('*/30 * * * *', async () => {
        console.log('[Scheduler] Processing pending extractions...');
        try {
            await extractAllPending();
        }
        catch (err) {
            console.error('[Scheduler] Extraction failed:', err);
        }
    });

    // Cleanup old scrape runs weekly on Sunday at 3 AM
    cron.schedule('0 3 * * 0', async () => {
        console.log('[Scheduler] Cleaning up old scrape runs...');
        try {
            await cleanupOldRuns();
        }
        catch (err) {
            console.error('[Scheduler] Cleanup failed:', err);
        }
    });

    console.log(`Scheduler started with tasks: GeM sync (every ${GEM_SYNC_MINUTES}m), scrape all (every 1h), new-tender alerts (15m), deadlines (daily 8am), extraction (30m), cleanup (weekly)`);
}
