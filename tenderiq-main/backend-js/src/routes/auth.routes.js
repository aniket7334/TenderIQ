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
const zod_1 = require("zod");
const authService = __importStar(require("../services/auth.service"));
const auth_1 = require("../middleware/auth");
const errorHandler_1 = require("../middleware/errorHandler");
const router = (0, express_1.Router)();
const { loginGuard, passwordProblem } = require('../middleware/security');
const cookies = require('../middleware/cookies');
const jwt = require('jsonwebtoken');
const { config } = require('../config');
const RegisterSchema = zod_1.z.object({
    email: zod_1.z.string().email(),
    password: zod_1.z.string().min(1),
    full_name: zod_1.z.string().min(1),
});
const LoginSchema = zod_1.z.object({
    username: zod_1.z.string().email().optional(),
    email: zod_1.z.string().email().optional(),
    password: zod_1.z.string().min(1),
});
const RefreshSchema = zod_1.z.object({
    refresh_token: zod_1.z.string().min(1),
});
router.post('/register', async (req, res) => {
    try {
        const data = RegisterSchema.parse(req.body);
        // Same password rule as the sign-up page — enforced on the server too
        const weak = passwordProblem(data.password);
        if (weak)
            return res.status(422).json({ detail: weak });
        // No sign-in here: the account waits for an admin's approval (see account.service.js)
        const result = await authService.registerUser(data.email, data.password, data.full_name);
        res.status(201).json(result);
    }
    catch (err) {
        if (err instanceof zod_1.z.ZodError)
            return res.status(422).json({ detail: err.issues });
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
router.post('/login', async (req, res) => {
    try {
        const data = LoginSchema.parse(req.body);
        const email = data.email || data.username;
        if (!email)
            throw new errorHandler_1.AppError('Email is required', 422);
        // Too many wrong passwords for this email from this network → locked for a while
        const locked = loginGuard.lockedMinutes(req, email);
        if (locked) {
            require('../services/audit.service').logAction(null, 'auth', null, 'login_locked_out', { email: String(email).toLowerCase().slice(0, 120), minutes_left: locked }, req.ip).catch(() => {});
            return res.status(429).json({ detail: `Too many failed sign-in attempts. Please try again in ${locked} minute${locked === 1 ? '' : 's'}.` });
        }
        try {
            const session = await authService.loginUser(email, data.password, req);
            loginGuard.succeeded(req, email);
            // Tokens go into HttpOnly cookies — never into the page's JavaScript
            cookies.setAccessCookie(res, req, session.access_token);
            cookies.setRefreshCookie(res, req, session.refresh_token);
            require('../services/audit.service').logAction(session.user?.id, 'auth', session.user?.id, 'login', { role: session.user?.role, browser: String(req.headers['user-agent'] || '').slice(0, 160) }, req.ip).catch(() => {});
            return res.json({ user: session.user, token_type: 'cookie' });
        }
        catch (loginErr) {
            if (loginErr instanceof errorHandler_1.AppError && loginErr.statusCode === 403) {
                // Right password but the account can't sign in (pending / rejected / deactivated)
                require('../services/audit.service').logAction(null, 'auth', null, 'login_blocked', { email: String(email).toLowerCase().slice(0, 120), reason: loginErr.message }, req.ip).catch(() => {});
            }
            if (loginErr instanceof errorHandler_1.AppError && loginErr.statusCode === 401) {
                loginGuard.failed(req, email);
                require('../services/audit.service').logAction?.(null, 'auth', null, 'login_failed', { email: String(email).toLowerCase(), ip: req.ip }, req.ip)?.catch?.(() => {});
            }
            throw loginErr;
        }
    }
    catch (err) {
        if (err instanceof zod_1.z.ZodError)
            return res.status(422).json({ detail: err.issues });
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
router.post('/refresh', async (req, res) => {
    try {
        const fromCookie = cookies.parseCookies(req)[cookies.REFRESH];
        if (fromCookie && !cookies.hasAppHeader(req))
            return res.status(403).json({ detail: 'Request blocked (missing TenderIQ header).' });
        const token = fromCookie || RefreshSchema.parse(req.body || {}).refresh_token;
        const result = await authService.refreshToken(token);
        cookies.setAccessCookie(res, req, result.access_token);
        res.json({ ok: true });
    }
    catch (err) {
        if (err instanceof zod_1.z.ZodError)
            return res.status(401).json({ detail: 'Not signed in' });
        if (err instanceof errorHandler_1.AppError) {
            if (err.statusCode === 401) cookies.clearAuthCookies(res, req);
            return res.status(err.statusCode).json({ detail: err.message });
        }
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /logout - end this session on the server and clear the cookies
router.post('/logout', async (req, res) => {
    try {
        const jar = cookies.parseCookies(req);
        if ((jar[cookies.ACCESS] || jar[cookies.REFRESH]) && !cookies.hasAppHeader(req))
            return res.status(403).json({ detail: 'Request blocked (missing TenderIQ header).' });
        for (const token of [jar[cookies.ACCESS], jar[cookies.REFRESH]]) {
            if (!token) continue;
            // Even an expired token still names its session — end it
            const payload = jwt.decode(token);
            if (payload?.sid) await authService.logoutSession(payload.sid);
        }
        const who = jwt.decode(jar[cookies.ACCESS] || jar[cookies.REFRESH] || '') || null;
        if (who?.sub) require('../services/audit.service').logAction(who.sub, 'auth', who.sub, 'logout', null, req.ip).catch(() => {});
    }
    catch (err) {
        console.error('[Auth] logout failed:', err.message);
    }
    cookies.clearAuthCookies(res, req);
    res.json({ ok: true });
});
// The user's own account (Profile → Security and data), 15 Dec 2026 — myAccount.service.js
const myAccount = require('../services/myAccount.service');
const sendErr = (res, err, what) => {
    if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
    console.error(`[Account] ${what} failed:`, err.message);
    res.status(500).json({ detail: 'Internal server error' });
};
// POST /change-password { current_password, new_password } — other sign-ins are ended
router.post('/change-password', auth_1.authenticate, async (req, res) => {
    try { res.json(await myAccount.changePassword(req.user, { currentPassword: req.body?.current_password, newPassword: req.body?.new_password }, req.ip)); }
    catch (err) { sendErr(res, err, 'change password'); }
});
// GET /my-data — everything kept about the signed-in user, as a JSON file
router.get('/my-data', auth_1.authenticate, async (req, res) => {
    try {
        const data = await myAccount.exportMyData(req.user, req.ip);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="TenderIQ_my_data_${new Date().toISOString().slice(0, 10)}.json"`);
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(JSON.stringify(data, null, 2));
    }
    catch (err) { sendErr(res, err, 'download my data'); }
});
// POST /delete-account { password, confirm: "DELETE" } — personal data removed, account closed, signed out
router.post('/delete-account', auth_1.authenticate, async (req, res) => {
    try {
        await myAccount.deleteMyAccount(req.user, { password: req.body?.password, confirm: req.body?.confirm }, req.ip);
        cookies.clearAuthCookies(res, req);
        res.json({ ok: true });
    }
    catch (err) { sendErr(res, err, 'delete account'); }
});
router.get('/me', auth_1.authenticate, async (req, res) => {
    try {
        const user = await authService.getUserById(req.user.id);
        res.json(user);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// Forgot password with a 6-digit code by email (passwordReset.service.js). Public; rate-limited in index.js.
const reset = require('../services/passwordReset.service');
const resetError = (res, err) => {
    if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
    console.error('[Password reset]', err.message);
    return res.status(500).json({ detail: 'Something went wrong. Please try again.' });
};
// POST /forgot-password - email a code (the answer is the same whether or not the account exists)
router.post('/forgot-password', async (req, res) => {
    const email = String(req.body?.email || '').trim();
    if (!zod_1.z.string().email().safeParse(email).success) return res.status(422).json({ detail: 'Enter a valid email address.' });
    try { res.json(await reset.requestCode(email, req.ip)); } catch (err) { resetError(res, err); }
});
// POST /forgot-password/verify - check the code → a one-time reset token
router.post('/forgot-password/verify', async (req, res) => {
    try { res.json(await reset.verifyCode(req.body?.email, req.body?.code, req.ip)); } catch (err) { resetError(res, err); }
});
// POST /forgot-password/reset - the new password (signs the account out everywhere)
router.post('/forgot-password/reset', async (req, res) => {
    try { res.json(await reset.resetPassword(req.body?.reset_token, req.body?.password, req.ip)); } catch (err) { resetError(res, err); }
});
router.post('/oauth/:provider', async (_req, res) => {
    res.status(501).json({ detail: 'OAuth not implemented' });
});
exports.default = router;
//# sourceMappingURL=auth.routes.js.map