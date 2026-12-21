/*
 * MMM-MotionDetect – node helper
 *
 * - merges defaults, config.js and web GUI settings and sends them to the mirror
 * - stores persons / face descriptors, alert snapshots and an event log in the data directory
 * - sends alert e-mails (nodemailer)
 * - serves the web GUI at /motiondetect and its REST API at /motiondetect/api/...
 *
 * Data directory: ~/.mmm-motiondetect (override with env MMM_MOTIONDETECT_DATA).
 * It is deliberately outside of the module folder, because MagicMirror serves the
 * module folder publicly under /modules/MMM-MotionDetect/.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const NodeHelper = require("node_helper");

let Log;
try {
	Log = require("logger");
} catch {
	Log = console;
}

const DEFAULTS = require("./lib/defaults");
const { deepMerge, diff, sanitize, clone, isHolidayActive, slugify, hashPassword, verifyPassword, generateToken, hashToken, verifyToken, format } = require("./lib/utils");
const { sendMail } = require("./lib/mailer");
const { PiCamera } = require("./lib/picamera");

const MASK = "********";
const BASE = "/motiondetect";
const MAX_EVENTS = 200;
const MAX_ALERT_IMAGES = 50;
const MAX_FACES_PER_PERSON = 30;
const COOKIE = "md_token";
const MAX_FAILURES = 10;
const LOCKOUT_MINUTES = 10;

module.exports = NodeHelper.create({
	start () {
		this.dataDir = process.env.MMM_MOTIONDETECT_DATA || path.join(os.homedir(), ".mmm-motiondetect");
		for (const dir of [this.dataDir, this.dir("faces"), this.dir("alerts")]) fs.mkdirSync(dir, { recursive: true });

		const cache = this.readJson("config-cache.json", {});
		this.userConfig = cache.config || {};
		this.mirrorLanguage = cache.language || "en";
		this.overrides = this.readJson("settings.json", {});
		this.persons = this.readJson("persons.json", []);
		this.events = this.readJson("events.json", []);

		this.status = null;
		this.statusAt = 0;
		this.lastAlertAt = 0;
		this.captures = new Map();
		this.piCamera = new PiCamera({ log: Log });

		this.registerRoutes();
		Log.log(`[MMM-MotionDetect] web GUI available at http://<mirror-ip>:<port>${BASE}  (data: ${this.dataDir})`);
	},

	stop () {
		if (this.piCamera) this.piCamera.stop();
	},

	// ------------------------------------------------------------------ storage helpers

	dir (...parts) {
		return path.join(this.dataDir, ...parts);
	},

	readJson (file, fallback) {
		try {
			return JSON.parse(fs.readFileSync(this.dir(file), "utf8"));
		} catch {
			return fallback;
		}
	},

	writeJson (file, data) {
		const target = this.dir(file);
		const tmp = `${target}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
		fs.renameSync(tmp, target);
	},

	// ------------------------------------------------------------------ settings

	/** defaults <- config.js <- web GUI */
	getSettings () {
		return deepMerge(deepMerge(clone(DEFAULTS), sanitize(this.userConfig, DEFAULTS)), this.overrides);
	},

	baseSettings () {
		return deepMerge(clone(DEFAULTS), sanitize(this.userConfig, DEFAULTS));
	},

	language () {
		return this.getSettings().language || this.mirrorLanguage || "en";
	},

	translations (lang) {
		const read = (l) => {
			try {
				return JSON.parse(fs.readFileSync(path.join(this.path, "translations", `${l}.json`), "utf8"));
			} catch {
				return {};
			}
		};
		const code = String(lang || "en").toLowerCase().replace(/[^a-z-]/g, "");
		return { ...read("en"), ...read(code.split("-")[0]), ...read(code) };
	},

	availableLanguages () {
		try {
			return fs.readdirSync(path.join(this.path, "translations")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
		} catch {
			return ["en"];
		}
	},

	/** Settings for the mirror – without secrets. */
	broadcastSettings () {
		const settings = this.getSettings();
		delete settings.email;
		delete settings.admin;
		this.sendSocketNotification("SETTINGS", {
			settings,
			persons: this.persons.map((p) => ({
				id: p.id,
				name: p.name,
				slug: p.slug,
				descriptors: p.faces.map((f) => f.descriptor)
			}))
		});
	},

	maskedSettings () {
		const s = this.getSettings();
		if (s.email.pass) s.email.pass = MASK;
		if (s.admin.password) s.admin.password = MASK;
		if (s.admin.token) s.admin.token = MASK;
		return s;
	},

	/** Stores a new (hashed) access token, or "" to revoke it. */
	setAdminToken (stored) {
		const merged = this.getSettings();
		merged.admin.token = stored;
		this.overrides = diff(this.baseSettings(), merged, DEFAULTS);
		this.writeJson("settings.json", this.overrides);
	},

	saveSettings (posted) {
		const current = this.getSettings();
		const clean = sanitize(posted, DEFAULTS);
		const merged = deepMerge(current, clean);
		if (clean.email && clean.email.pass === MASK) merged.email.pass = current.email.pass;
		if (clean.admin && clean.admin.password !== undefined) {
			const pw = clean.admin.password;
			if (pw === MASK) merged.admin.password = current.admin.password;
			else if (pw) merged.admin.password = hashPassword(pw);
			else merged.admin.password = "";
		}
		merged.admin.token = current.admin.token; // only changed via /api/token
		this.overrides = diff(this.baseSettings(), merged, DEFAULTS);
		this.writeJson("settings.json", this.overrides);
		this.broadcastSettings();
	},

	// ------------------------------------------------------------------ events

	addEvent (event) {
		this.events.unshift({ time: Date.now(), ...event });
		this.events.length = Math.min(this.events.length, MAX_EVENTS);
		clearTimeout(this.eventSaveTimer);
		this.eventSaveTimer = setTimeout(() => {
			try {
				this.writeJson("events.json", this.events);
			} catch (e) {
				Log.error(`[MMM-MotionDetect] could not save events: ${e.message}`);
			}
		}, 2000);
	},

	// ------------------------------------------------------------------ socket

	socketNotificationReceived (notification, payload) {
		switch (notification) {
			case "INIT":
				this.userConfig = (payload && payload.config) || {};
				this.mirrorLanguage = (payload && payload.language) || "en";
				this.writeJson("config-cache.json", { config: this.userConfig, language: this.mirrorLanguage });
				this.broadcastSettings();
				break;
			case "STATUS":
				this.status = payload;
				this.statusAt = Date.now();
				break;
			case "EVENT":
				if (payload && typeof payload.type === "string") this.addEvent({ type: payload.type, name: payload.name });
				break;
			case "ALERT":
				this.handleAlert(payload).catch((e) => Log.error(`[MMM-MotionDetect] alert failed: ${e.message}`));
				break;
			case "CAPTURE_RESULT": {
				const pending = payload && this.captures.get(payload.requestId);
				if (pending) {
					this.captures.delete(payload.requestId);
					clearTimeout(pending.timer);
					if (payload.error) pending.reject(new Error(payload.error));
					else pending.resolve(payload);
				}
				break;
			}
			case "SET_HOLIDAY":
				this.saveSettings({ holiday: { enabled: Boolean(payload) } });
				this.addEvent({ type: payload ? "holiday_on" : "holiday_off" });
				break;
		}
	},

	// ------------------------------------------------------------------ alerts / e-mail

	async handleAlert (alert) {
		const s = this.getSettings();
		const now = Date.now();
		if (!isHolidayActive(s.holiday)) return;
		if (now - this.lastAlertAt < s.holiday.cooldownMinutes * 60000) {
			this.addEvent({ type: "cooldown" });
			return;
		}
		this.lastAlertAt = now;

		let file = null;
		const image = this.decodeImage(alert && alert.image);
		if (image) {
			file = `${new Date(now).toISOString().replace(/[:.]/g, "-")}.jpg`;
			fs.writeFileSync(this.dir("alerts", file), image.buffer);
			this.pruneAlerts();
		}
		const type = alert && alert.type === "unknown_face" ? "unknown_face" : "motion";
		this.addEvent({ type: "alert", reason: type, file });

		if (!s.email.enabled) return;
		const t = this.translations(this.language());
		const vars = {
			reason: t[`REASON_${type}`] || type,
			time: new Date(now).toLocaleString(this.language())
		};
		const text = format(t.EMAIL_ALERT_BODY, vars);
		const message = {
			subject: `${s.email.subjectPrefix} ${format(t.EMAIL_ALERT_SUBJECT, vars)}`.trim(),
			text,
			html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>${image ? "<p><img src=\"cid:snapshot\" style=\"max-width:100%\"></p>" : ""}`,
			attachments: image ? [{ filename: "snapshot.jpg", content: image.buffer, cid: "snapshot" }] : []
		};
		try {
			await sendMail(s.email, message);
			this.addEvent({ type: "email_sent" });
		} catch (e) {
			Log.error(`[MMM-MotionDetect] e-mail failed: ${e.message}`);
			this.addEvent({ type: "email_failed", error: e.message });
		}
	},

	decodeImage (dataUrl) {
		const m = (/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/).exec(String(dataUrl || ""));
		if (!m) return null;
		return { type: m[1], buffer: Buffer.from(m[2], "base64") };
	},

	listAlerts () {
		try {
			return fs.readdirSync(this.dir("alerts")).filter((f) => f.endsWith(".jpg")).sort().reverse();
		} catch {
			return [];
		}
	},

	pruneAlerts () {
		this.listAlerts().slice(MAX_ALERT_IMAGES).forEach((f) => fs.rmSync(this.dir("alerts", f), { force: true }));
	},

	// ------------------------------------------------------------------ capture via mirror camera

	mirrorOnline () {
		return Boolean(this.status) && Date.now() - this.statusAt < 6000;
	},

	requestCapture (timeout = 15000) {
		if (!this.mirrorOnline()) return Promise.reject(Object.assign(new Error("offline"), { code: "ERR_OFFLINE" }));
		return new Promise((resolve, reject) => {
			const requestId = crypto.randomUUID();
			const timer = setTimeout(() => {
				this.captures.delete(requestId);
				reject(new Error("timeout"));
			}, timeout);
			this.captures.set(requestId, { resolve, reject, timer });
			this.sendSocketNotification("CAPTURE_REQUEST", { requestId });
		});
	},

	// ------------------------------------------------------------------ persons

	publicPerson (p) {
		return { id: p.id, name: p.name, slug: p.slug, faces: p.faces.map((f) => ({ id: f.id, created: f.created })) };
	},

	findPerson (id) {
		return this.persons.find((p) => p.id === id);
	},

	savePersons () {
		this.writeJson("persons.json", this.persons);
		this.broadcastSettings();
	},

	validateName (name, exceptId) {
		const clean = String(name || "").trim().slice(0, 50);
		const slug = slugify(clean);
		if (!clean || !slug) throw httpError(400, "invalid name");
		if (["always", "everyone"].includes(slug)) throw httpError(400, "reserved name");
		if (this.persons.some((p) => p.slug === slug && p.id !== exceptId)) throw httpError(409, "name exists");
		return { name: clean, slug };
	},

	addFace (person, descriptor, imageDataUrl) {
		if (!Array.isArray(descriptor) || descriptor.length !== 128 || !descriptor.every((n) => typeof n === "number" && Number.isFinite(n))) {
			throw httpError(400, "invalid descriptor");
		}
		if (person.faces.length >= MAX_FACES_PER_PERSON) throw httpError(400, `max ${MAX_FACES_PER_PERSON} faces per person`);
		const face = { id: crypto.randomUUID(), created: Date.now(), descriptor: descriptor.map((n) => Math.round(n * 1e6) / 1e6) };
		const image = this.decodeImage(imageDataUrl);
		if (image) {
			fs.mkdirSync(this.dir("faces", person.id), { recursive: true });
			fs.writeFileSync(this.dir("faces", person.id, `${face.id}.jpg`), image.buffer);
		}
		person.faces.push(face);
		return face;
	},

	// ------------------------------------------------------------------ authentication helpers

	isLockedOut (ip) {
		const f = this.failures && this.failures.get(ip);
		return Boolean(f && f.lockedUntil > Date.now());
	},

	/** After MAX_FAILURES wrong passwords / tokens within LOCKOUT_MINUTES the client is locked out. */
	registerFailure (ip) {
		if (!this.failures) this.failures = new Map();
		const now = Date.now();
		let f = this.failures.get(ip);
		if (!f || now - f.first > LOCKOUT_MINUTES * 60000) f = { first: now, count: 0, lockedUntil: 0 };
		f.count++;
		if (f.count >= MAX_FAILURES) {
			f.lockedUntil = now + LOCKOUT_MINUTES * 60000;
			Log.warn(`[MMM-MotionDetect] too many failed logins from ${ip}, locked for ${LOCKOUT_MINUTES} min`);
			this.addEvent({ type: "login_locked", name: ip });
		}
		this.failures.set(ip, f);
	},

	cookieAttributes (req) {
		return `Path=${BASE}; HttpOnly; SameSite=Lax${req.secure ? "; Secure" : ""}`;
	},

	setTokenCookie (req, res, token) {
		res.append("Set-Cookie", `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${365 * 24 * 3600}; ${this.cookieAttributes(req)}`);
	},

	clearTokenCookie (req, res) {
		res.append("Set-Cookie", `${COOKIE}=; Max-Age=0; ${this.cookieAttributes(req)}`);
	},

	/** Small translated page to enter the access token. */
	loginPage (invalid) {
		const t = this.translations(this.language());
		return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MMM-MotionDetect</title><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#101418;color:#e6e9ed;font:15px/1.45 system-ui,sans-serif}
form{background:#1a2027;border:1px solid #2b333d;border-radius:10px;padding:24px;width:min(380px,90vw)}
h1{font-size:18px;margin:0 0 8px}p{color:#8b96a3;margin:0 0 16px}.err{color:#ef5350}
input,button{font:inherit;width:100%;box-sizing:border-box;padding:9px 12px;border-radius:7px;border:1px solid #2b333d;background:#232a33;color:inherit}
button{margin-top:10px;background:#3d8bfd;border-color:#3d8bfd;color:#fff;cursor:pointer}</style></head><body>
<form method="get" action="${BASE.slice(1)}"><h1>${escapeHtml(t.AUTH_TITLE)}</h1>
${invalid ? `<p class="err">${escapeHtml(t.AUTH_INVALID)}</p>` : `<p>${escapeHtml(t.AUTH_TEXT)}</p>`}
<input name="token" type="password" autocomplete="off" placeholder="${escapeHtml(t.AUTH_PLACEHOLDER)}" required autofocus>
<button>${escapeHtml(t.AUTH_SUBMIT)}</button></form></body></html>`;
	},

	// ------------------------------------------------------------------ web GUI / REST API

	registerRoutes () {
		const app = this.expressApp;
		if (!app) {
			Log.warn("[MMM-MotionDetect] no express app available - web GUI disabled");
			return;
		}

		// Access is granted with a valid token (Bearer header, X-MotionDetect-Token header,
		// cookie set by the token link, or ?token=) or with the password (HTTP Basic auth).
		const auth = (req, res, next) => {
			const { password, token } = this.getSettings().admin;
			if (!password && !token) return next();

			const ip = req.ip || (req.socket && req.socket.remoteAddress) || "?";
			if (this.isLockedOut(ip)) {
				res.set("Retry-After", String(LOCKOUT_MINUTES * 60));
				return res.status(429).send("Too many failed attempts");
			}

			const givenToken = requestToken(req);
			if (token && givenToken && verifyToken(givenToken, token)) return next();

			const basic = (/^Basic (.+)$/i).exec(req.headers.authorization || "");
			if (password && basic) {
				const decoded = Buffer.from(basic[1], "base64").toString("utf8");
				if (verifyPassword(decoded.slice(decoded.indexOf(":") + 1), password)) return next();
			}

			if (givenToken || basic) this.registerFailure(ip);
			if (password) res.set("WWW-Authenticate", "Basic realm=\"MMM-MotionDetect\", charset=\"UTF-8\"");
			if (req.path.replace(/\/$/, "") === BASE) {
				res.set("Cache-Control", "no-store");
				return res.status(401).type("html").send(this.loginPage(Boolean(givenToken)));
			}
			return res.status(401).json({ error: "authentication required", code: "ERR_AUTH" });
		};

		// wraps async handlers, parses JSON bodies and maps errors to HTTP responses
		const h = (fn) => async (req, res) => {
			try {
				if (["POST", "PUT"].includes(req.method)) req.json = await readJsonBody(req);
				const result = await fn(req, res);
				if (!res.headersSent) res.json(result === undefined ? { ok: true } : result);
			} catch (e) {
				const status = e.status || (e.code === "ERR_OFFLINE" ? 503 : 500);
				if (!res.headersSent) res.status(status).json({ error: e.message, code: e.code });
			}
		};

		app.get(BASE, auth, (req, res) => {
			// token link: remember the token in a cookie and remove it from the address bar
			const { token } = this.getSettings().admin;
			if (typeof req.query.token === "string" && token && verifyToken(req.query.token, token)) {
				this.setTokenCookie(req, res, req.query.token);
				return res.redirect(303, req.path.endsWith("/") ? `../${BASE.slice(1)}` : BASE.slice(1));
			}
			if (req.path.endsWith("/")) return res.redirect(301, `../${BASE.slice(1)}`);
			res.set("Cache-Control", "no-store");
			return res.sendFile(path.join(this.path, "public", "admin.html"));
		});

		const api = `${BASE}/api`;

		app.get(`${api}/translations/:lang`, (req, res) => res.json(this.translations(req.params.lang)));

		app.get(`${api}/info`, auth, h(() => ({
			languages: this.availableLanguages(),
			mirrorLanguage: this.mirrorLanguage,
			dataDir: this.dataDir
		})));

		// ---- Raspberry Pi camera frames for the mirror itself. The mirror has no login, so
		// only the browser running on this machine may read them.
		app.get(`${BASE}/camera.jpg`, h(async (req, res) => {
			if (!isLocalRequest(req)) throw httpError(403, "only available on the mirror itself");
			const { width, height } = this.getSettings().camera;
			const r = await this.piCamera.getFrame({ width: evenSize(width, 640), height: evenSize(height, 480) });
			res.set("Cache-Control", "no-store");
			if (r.missing) throw httpError(404, "no Raspberry Pi camera found");
			if (r.error) throw httpError(500, r.error);
			if (r.starting) throw httpError(503, "camera is starting");
			res.type("jpeg").send(r.frame);
		}));

		// ---- settings
		app.get(`${api}/settings`, auth, h(() => ({ settings: this.maskedSettings(), defaults: DEFAULTS })));
		app.post(`${api}/settings`, auth, h((req) => {
			this.saveSettings(req.json.settings || {});
			this.addEvent({ type: "settings_saved" });
			return { settings: this.maskedSettings() };
		}));
		app.post(`${api}/settings/reset`, auth, h(() => {
			// keep GUI password and access token, otherwise the user could lock himself out
			const admin = {};
			for (const k of ["password", "token"]) {
				if (this.overrides.admin && this.overrides.admin[k] !== undefined) admin[k] = this.overrides.admin[k];
			}
			this.overrides = Object.keys(admin).length ? { admin } : {};
			this.writeJson("settings.json", this.overrides);
			this.broadcastSettings();
			return { settings: this.maskedSettings() };
		}));

		// ---- access token
		app.post(`${api}/token`, auth, h((req, res) => {
			const token = generateToken();
			this.setAdminToken(hashToken(token));
			this.setTokenCookie(req, res, token); // keep this browser logged in
			this.addEvent({ type: "token_created" });
			return { token };
		}));
		app.delete(`${api}/token`, auth, h((req, res) => {
			this.setAdminToken("");
			this.clearTokenCookie(req, res);
			this.addEvent({ type: "token_revoked" });
		}));

		// ---- status
		app.get(`${api}/status`, auth, h(() => {
			const s = this.getSettings();
			return {
				online: this.mirrorOnline(),
				status: this.status,
				holidayActive: isHolidayActive(s.holiday),
				lastAlertAt: this.lastAlertAt,
				persons: this.persons.map((p) => ({ name: p.name, slug: p.slug }))
			};
		}));
		app.post(`${api}/holiday`, auth, h((req) => {
			const enabled = Boolean(req.json.enabled);
			this.saveSettings({ holiday: { enabled } });
			this.addEvent({ type: enabled ? "holiday_on" : "holiday_off" });
			return { enabled };
		}));
		app.post(`${api}/capture`, auth, h(async () => {
			const r = await this.requestCapture();
			return { image: r.image, width: r.width, height: r.height, faceApiReady: r.faceApiReady, faces: (r.faces || []).map(({ descriptor, ...f }) => f) };
		}));

		// ---- events & alerts
		app.get(`${api}/events`, auth, h(() => this.events));
		app.delete(`${api}/events`, auth, h(() => {
			this.events = [];
			this.writeJson("events.json", this.events);
		}));
		app.get(`${api}/alerts`, auth, h(() => this.listAlerts()));
		app.get(`${api}/alerts/:file`, auth, (req, res) => {
			const file = req.params.file;
			if (!(/^[\w.-]+\.jpg$/).test(file) || !this.listAlerts().includes(file)) return res.sendStatus(404);
			return res.sendFile(this.dir("alerts", file));
		});
		app.delete(`${api}/alerts`, auth, h(() => {
			this.listAlerts().forEach((f) => fs.rmSync(this.dir("alerts", f), { force: true }));
		}));

		// ---- e-mail
		app.post(`${api}/test-email`, auth, h(async (req) => {
			// test with the settings currently shown in the form (password may be masked)
			const current = this.getSettings().email;
			const posted = sanitize(req.json.email || {}, DEFAULTS.email);
			const cfg = { ...current, ...posted };
			if (posted.pass === MASK) cfg.pass = current.pass;
			const t = this.translations(this.language());
			await sendMail(cfg, { subject: `${cfg.subjectPrefix} ${t.EMAIL_TEST_SUBJECT}`.trim(), text: t.EMAIL_TEST_BODY });
			this.addEvent({ type: "email_sent" });
		}));

		// ---- persons
		app.get(`${api}/persons`, auth, h(() => this.persons.map((p) => this.publicPerson(p))));
		app.post(`${api}/persons`, auth, h((req) => {
			const person = { id: crypto.randomUUID(), ...this.validateName(req.json.name), faces: [] };
			this.persons.push(person);
			this.savePersons();
			return this.publicPerson(person);
		}));
		app.put(`${api}/persons/:id`, auth, h((req) => {
			const person = this.findPerson(req.params.id);
			if (!person) throw httpError(404, "not found");
			Object.assign(person, this.validateName(req.json.name, person.id));
			this.savePersons();
			return this.publicPerson(person);
		}));
		app.delete(`${api}/persons/:id`, auth, h((req) => {
			const person = this.findPerson(req.params.id);
			if (!person) throw httpError(404, "not found");
			this.persons = this.persons.filter((p) => p !== person);
			fs.rmSync(this.dir("faces", person.id), { recursive: true, force: true });
			this.savePersons();
		}));
		app.post(`${api}/persons/:id/faces`, auth, h((req) => {
			const person = this.findPerson(req.params.id);
			if (!person) throw httpError(404, "not found");
			const faces = Array.isArray(req.json.faces) ? req.json.faces : [req.json];
			const added = faces.map((f) => this.addFace(person, f.descriptor, f.image));
			this.savePersons();
			return { added: added.length, person: this.publicPerson(person) };
		}));
		app.post(`${api}/persons/:id/capture`, auth, h(async (req) => {
			const person = this.findPerson(req.params.id);
			if (!person) throw httpError(404, "not found");
			const r = await this.requestCapture();
			if (!r.faces || !r.faces.length) throw httpError(422, "no face found");
			const face = r.faces[0]; // largest face
			this.addFace(person, face.descriptor, face.thumbnail);
			this.savePersons();
			return { added: 1, person: this.publicPerson(person) };
		}));
		app.get(`${api}/persons/:id/faces/:faceId`, auth, (req, res) => {
			const person = this.findPerson(req.params.id);
			const face = person && person.faces.find((f) => `${f.id}.jpg` === req.params.faceId || f.id === req.params.faceId);
			const file = face && this.dir("faces", person.id, `${face.id}.jpg`);
			if (!file || !fs.existsSync(file)) return res.sendStatus(404);
			return res.sendFile(file);
		});
		app.delete(`${api}/persons/:id/faces/:faceId`, auth, h((req) => {
			const person = this.findPerson(req.params.id);
			if (!person) throw httpError(404, "not found");
			const face = person.faces.find((f) => f.id === req.params.faceId);
			if (!face) throw httpError(404, "not found");
			person.faces = person.faces.filter((f) => f !== face);
			fs.rmSync(this.dir("faces", person.id, `${face.id}.jpg`), { force: true });
			this.savePersons();
			return this.publicPerson(person);
		}));
	}
});

// ------------------------------------------------------------------ helpers

function httpError (status, message) {
	return Object.assign(new Error(message), { status });
}

/** Token from "Authorization: Bearer", "X-MotionDetect-Token", the cookie or ?token= */
function requestToken (req) {
	const bearer = (/^Bearer\s+(\S+)$/i).exec(req.headers.authorization || "");
	if (bearer) return bearer[1];
	if (req.headers["x-motiondetect-token"]) return String(req.headers["x-motiondetect-token"]);
	if (req.query && typeof req.query.token === "string" && req.query.token) return req.query.token;
	for (const part of String(req.headers.cookie || "").split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === COOKIE) {
			try {
				return decodeURIComponent(part.slice(i + 1).trim()) || null;
			} catch {
				return null;
			}
		}
	}
	return null;
}

/** True if the request comes directly from this machine (not through a reverse proxy). */
function isLocalRequest (req) {
	if (req.headers["x-forwarded-for"] || req.headers.forwarded || req.headers["x-real-ip"]) return false;
	const plain = (a) => String(a || "").replace(/^::ffff:/, "");
	const remote = plain(req.socket.remoteAddress);
	return remote === "::1" || remote.startsWith("127.") || (remote !== "" && remote === plain(req.socket.localAddress));
}

/** Video sizes must be even, positive integers. */
function evenSize (value, fallback) {
	const n = Math.floor(Number(value) / 2) * 2;
	return n >= 64 && n <= 4096 ? n : fallback;
}

function escapeHtml (s) {
	return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
}

/** Reads a JSON request body (MagicMirror's express app has no body parser). */
function readJsonBody (req, limit = 20 * 1024 * 1024) {
	if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				reject(httpError(413, "payload too large"));
				req.destroy();
			} else {
				chunks.push(c);
			}
		});
		req.on("end", () => {
			if (!chunks.length) return resolve({});
			try {
				const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				resolve(data && typeof data === "object" ? data : {});
			} catch {
				reject(httpError(400, "invalid JSON"));
			}
		});
		req.on("error", reject);
	});
}
