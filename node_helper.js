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
const { deepMerge, diff, sanitize, clone, isHolidayActive, slugify, hashPassword, verifyPassword, format } = require("./lib/utils");
const { sendMail } = require("./lib/mailer");

const MASK = "********";
const BASE = "/motiondetect";
const MAX_EVENTS = 200;
const MAX_ALERT_IMAGES = 50;
const MAX_FACES_PER_PERSON = 30;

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

		this.registerRoutes();
		Log.log(`[MMM-MotionDetect] web GUI available at http://<mirror-ip>:<port>${BASE}  (data: ${this.dataDir})`);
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
		return s;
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

	// ------------------------------------------------------------------ web GUI / REST API

	registerRoutes () {
		const app = this.expressApp;
		if (!app) {
			Log.warn("[MMM-MotionDetect] no express app available - web GUI disabled");
			return;
		}

		const auth = (req, res, next) => {
			const stored = this.getSettings().admin.password;
			if (!stored) return next();
			const header = req.headers.authorization || "";
			const m = (/^Basic (.+)$/i).exec(header);
			if (m) {
				const decoded = Buffer.from(m[1], "base64").toString("utf8");
				const pw = decoded.slice(decoded.indexOf(":") + 1);
				if (verifyPassword(pw, stored)) return next();
			}
			res.set("WWW-Authenticate", "Basic realm=\"MMM-MotionDetect\", charset=\"UTF-8\"");
			return res.status(401).send("Authentication required");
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

		// ---- settings
		app.get(`${api}/settings`, auth, h(() => ({ settings: this.maskedSettings(), defaults: DEFAULTS })));
		app.post(`${api}/settings`, auth, h((req) => {
			this.saveSettings(req.json.settings || {});
			this.addEvent({ type: "settings_saved" });
			return { settings: this.maskedSettings() };
		}));
		app.post(`${api}/settings/reset`, auth, h(() => {
			const pw = this.overrides.admin && this.overrides.admin.password;
			this.overrides = pw ? { admin: { password: pw } } : {}; // keep the GUI password
			this.writeJson("settings.json", this.overrides);
			this.broadcastSettings();
			return { settings: this.maskedSettings() };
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
