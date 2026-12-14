"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = require("../middleware/auth");
const errorHandler_1 = require("../middleware/errorHandler");
const alertService = __importStar(require("../services/alert.service"));
const router = (0, express_1.Router)();
// GET / - List alerts (authenticated)
router.get('/', auth_1.authenticate, async (req, res) => {
    try {
        const params = {};
        if (req.query.alert_type !== undefined) {
            params.alertType = req.query.alert_type;
        }
        if (req.query.is_read !== undefined) {
            params.isRead = req.query.is_read === 'true';
        }
        if (req.query.page !== undefined) {
            params.page = parseInt(req.query.page, 10);
        }
        if (req.query.page_size !== undefined) {
            params.pageSize = parseInt(req.query.page_size, 10);
        }
        params.viewer = req.user.role === 'viewer'; // viewers: tender alerts only
        const result = await alertService.listAlerts(req.user.id, params);
        res.json(result);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /unread-count - For the header bell (polled every minute)
router.get('/unread-count', auth_1.authenticate, async (req, res) => {
    try {
        res.json({ unread: await alertService.getUnreadCount(req.user.id, { viewer: req.user.role === 'viewer' }) });
    }
    catch (err) {
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /system - Unread system problems for the admin pop-up (source not working / working again,
// server memory high, server restarted after a crash). Newest first, at most 10.
router.get('/system', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const { pool } = require('../db');
        const types = require('../services/sourceHealth.service').SYSTEM_ALERT_TYPES;
        const [rows] = await pool.query(
            `SELECT id, alert_type, message, created_at FROM alerts
              WHERE user_id = ? AND is_read = 0 AND alert_type IN (?)
              ORDER BY created_at DESC LIMIT 10`, [req.user.id, types]);
        res.json({ items: rows });
    }
    catch (err) {
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /today?scope=mine|all - Tenders added today (Alerts page)
router.get('/today', auth_1.authenticate, async (req, res) => {
    try {
        const scope = req.query.scope === 'all' ? 'all' : 'mine';
        res.json(await alertService.getTodaySummary(req.user.id, scope));
    }
    catch (err) {
        console.error('[Alerts] today summary failed:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// PATCH /:alert_id/read - Mark alert as read (authenticated)
router.patch('/:alert_id/read', auth_1.authenticate, async (req, res) => {
    try {
        const alertId = req.params.alert_id;
        const alert = await alertService.markRead(alertId, req.user.id);
        if (!alert) return res.status(404).json({ detail: 'Alert not found' });
        res.json(alert);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:alert_id/read - Mark single alert read via POST (workaround)
router.post('/:alert_id/read', auth_1.authenticate, async (req, res) => {
    try {
        const alertId = req.params.alert_id;
        const alert = await alertService.markRead(alertId, req.user.id);
        if (!alert) return res.status(404).json({ detail: 'Alert not found' });
        res.json(alert);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /mark-all-read - Mark all alerts as read (authenticated)
router.post('/mark-all-read', auth_1.authenticate, async (req, res) => {
    try {
        const result = await alertService.markAllRead(req.user.id);
        res.json(result);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:alert_id/delete - Delete alert via POST (workaround for hosts blocking DELETE)
router.post('/:alert_id/delete', auth_1.authenticate, async (req, res) => {
    try {
        const alertId = req.params.alert_id;
        const { pool } = require('../db');
        const [rows] = await pool.execute('SELECT id FROM alerts WHERE id = ? AND user_id = ?', [alertId, req.user.id]);
        if (!rows.length) {
            return res.status(404).json({ detail: 'Alert not found' });
        }
        await pool.execute('DELETE FROM alerts WHERE id = ? AND user_id = ?', [alertId, req.user.id]);
        res.status(204).send();
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /settings - Get alert settings (authenticated)
router.get('/settings', auth_1.authenticate, async (req, res) => {
    try {
        const settings = await alertService.getAlertSettings(req.user.id);
        res.json(settings);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /digest/test - send my daily email summary now (also when there is nothing new)
router.post('/digest/test', auth_1.authenticate, async (req, res) => {
    try {
        const r = await require('../services/dailyDigest.service').sendTo(req.user.id, { force: true });
        if (!r.sent) return res.status(502).json({ detail: r.error ? `The email could not be sent: ${r.error}` : `Not sent: ${r.reason}` });
        res.json({ ok: true, to: r.to, items: r.items, via: r.via });
    }
    catch (err) {
        console.error('[Digest] test failed:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// PATCH /settings - Update alert settings (authenticated)
router.patch('/settings', auth_1.authenticate, async (req, res) => {
    try {
        const updateData = {};
        if (req.body.email_alerts !== undefined) {
            updateData.emailAlerts = req.body.email_alerts;
        }
        if (req.body.deadline_reminder_days !== undefined) {
            updateData.deadlineReminderDays = req.body.deadline_reminder_days;
        }
        if (req.body.notify_new_tenders !== undefined) updateData.notifyNewTenders = !!req.body.notify_new_tenders;
        if (req.body.notify_deadlines !== undefined) updateData.notifyDeadlines = !!req.body.notify_deadlines;
        if (req.body.keyword_matches_only !== undefined) updateData.keywordMatchesOnly = !!req.body.keyword_matches_only;
        if (req.body.alert_categories !== undefined) updateData.alertCategories = req.body.alert_categories;
        if (req.body.daily_digest !== undefined) updateData.dailyDigest = !!req.body.daily_digest;
        const { settings, turnedOn } = await alertService.updateAlertSettings(req.user.id, updateData);
        // Closing-soon alerts: check right away so the user sees results immediately
        // (also re-check when the window or filters change while switched on)
        const filtersChanged = ['deadlineReminderDays', 'keywordMatchesOnly', 'alertCategories'].some((k) => updateData[k] !== undefined);
        if (turnedOn.deadlines || (settings.notify_deadlines && filtersChanged)) {
            const { checkUpcomingDeadlines } = require('../workers/alertTasks');
            await checkUpcomingDeadlines(req.user.id).catch((e) => console.error('[Alerts] deadline check failed:', e.message));
        }
        res.json(settings);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// Personal deadline alerts (set on a tender page): the user's list, the ones due for the on-screen
// pop-up, and "Remind me tomorrow" (hide the pop-up for today; tender_id = one tender, none = all)
const reminderService = require('../services/reminder.service');
router.get('/reminders', auth_1.authenticate, async (req, res) => {
    try { res.json({ items: await reminderService.listReminders(req.user.id) }); }
    catch { res.status(500).json({ detail: 'Internal server error' }); }
});
router.get('/reminders/due', auth_1.authenticate, async (req, res) => {
    try { res.json({ items: await reminderService.dueReminders(req.user.id) }); }
    catch { res.status(500).json({ detail: 'Internal server error' }); }
});
router.post('/reminders/hide', auth_1.authenticate, async (req, res) => {
    try { res.json(await reminderService.hideForToday(req.user.id, req.body?.tender_id || null)); }
    catch { res.status(500).json({ detail: 'Internal server error' }); }
});
exports.default = router;
//# sourceMappingURL=alert.routes.js.map