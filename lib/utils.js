const crypto = require("crypto");

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const clone = (v) => JSON.parse(JSON.stringify(v));

/** Recursively merges `src` into a copy of `target`. Arrays are replaced, not merged. */
function deepMerge (target, src) {
	const out = isPlainObject(target) ? { ...target } : {};
	if (!isPlainObject(src)) return out;
	for (const [key, value] of Object.entries(src)) {
		if (value === undefined) continue;
		out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : clone(value);
	}
	return out;
}

/** Returns the parts of `value` that differ from `base` (only for keys known in `schema`). */
function diff (base, value, schema) {
	const out = {};
	for (const key of Object.keys(schema)) {
		if (!(key in value)) continue;
		if (isPlainObject(schema[key])) {
			const d = diff(base[key] || {}, isPlainObject(value[key]) ? value[key] : {}, schema[key]);
			if (Object.keys(d).length) out[key] = d;
		} else if (JSON.stringify(base[key]) !== JSON.stringify(value[key])) {
			out[key] = clone(value[key]);
		}
	}
	return out;
}

/**
 * Coerces user supplied settings to the types of the defaults and drops unknown keys.
 * @param {object} value posted value
 * @param {object} schema defaults object used as type template
 */
function sanitize (value, schema) {
	const out = {};
	if (!isPlainObject(value)) return out;
	for (const [key, def] of Object.entries(schema)) {
		if (!(key in value)) continue;
		const v = value[key];
		if (isPlainObject(def)) {
			out[key] = sanitize(v, def);
		} else if (typeof def === "boolean") {
			out[key] = v === true || v === "true" || v === 1 || v === "1" || v === "on";
		} else if (typeof def === "number") {
			const n = Number(v);
			if (Number.isFinite(n)) out[key] = n;
		} else if (typeof def === "string") {
			out[key] = v === null || v === undefined ? "" : String(v).slice(0, 500);
		} else if (Array.isArray(def)) {
			if (key === "schedule") {
				out[key] = (Array.isArray(v) ? v : [])
					.filter((r) => r && isDate(r.from) && isDate(r.to))
					.map((r) => (r.from <= r.to ? { from: r.from, to: r.to } : { from: r.to, to: r.from }));
			} else {
				const list = Array.isArray(v) ? v : String(v || "").split(",");
				out[key] = list.map((s) => String(s).trim()).filter(Boolean);
			}
		}
	}
	return out;
}

const isDate = (s) => typeof s === "string" && (/^\d{4}-\d{2}-\d{2}$/).test(s);

/** Local date as YYYY-MM-DD */
function today (d = new Date()) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Holiday mode is active when switched on manually or when today is inside a scheduled range. */
function isHolidayActive (holiday, now = new Date()) {
	if (!holiday) return false;
	if (holiday.enabled) return true;
	const t = today(now);
	return (holiday.schedule || []).some((r) => r && r.from <= t && t <= r.to);
}

/** "Anna-Lena Müller" -> "anna-lena-muller" (used for the CSS class md-<slug>) */
function slugify (name) {
	return String(name)
		.toLowerCase()
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/ß/g, "ss")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

// ---- admin password hashing ----------------------------------------------

function hashPassword (password) {
	const salt = crypto.randomBytes(16).toString("hex");
	const hash = crypto.scryptSync(String(password), salt, 32).toString("hex");
	return `scrypt$${salt}$${hash}`;
}

function verifyPassword (password, stored) {
	if (!stored) return true;
	const given = String(password || "");
	if (stored.startsWith("scrypt$")) {
		const [, salt, hash] = stored.split("$");
		const test = crypto.scryptSync(given, salt, 32);
		const ref = Buffer.from(hash, "hex");
		return ref.length === test.length && crypto.timingSafeEqual(ref, test);
	}
	// plain text password from config.js
	const a = crypto.createHash("sha256").update(given).digest();
	const b = crypto.createHash("sha256").update(String(stored)).digest();
	return crypto.timingSafeEqual(a, b);
}

// ---- access token ---------------------------------------------------------

/** New random access token (192 bit, URL safe) */
function generateToken () {
	return crypto.randomBytes(24).toString("base64url");
}

/** Tokens are stored as SHA-256 hash; a token from config.js may be plain text. */
function hashToken (token) {
	return `sha256$${crypto.createHash("sha256").update(String(token)).digest("hex")}`;
}

function verifyToken (token, stored) {
	if (!stored || !token) return false;
	const given = crypto.createHash("sha256").update(String(token)).digest();
	const ref = stored.startsWith("sha256$")
		? Buffer.from(stored.slice(7), "hex")
		: crypto.createHash("sha256").update(String(stored)).digest();
	return ref.length === given.length && crypto.timingSafeEqual(ref, given);
}

/** Replaces {placeholders} in a string */
function format (str, vars = {}) {
	return String(str).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

module.exports = { isPlainObject, clone, deepMerge, diff, sanitize, isHolidayActive, today, slugify, hashPassword, verifyPassword, generateToken, hashToken, verifyToken, format };
