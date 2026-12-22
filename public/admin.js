/* MMM-MotionDetect – web GUI */
/* global faceapi */
(() => {
	"use strict";

	const ROOT = location.pathname.replace(/\/motiondetect\/?$/, "");
	const API = `${ROOT}/motiondetect/api`;
	const MODULE = `${ROOT}/modules/MMM-MotionDetect`;
	const MASK = "********";

	// ------------------------------------------------------------------ settings schema
	// k = settings path, t = type, l = label key, h = hint key
	const SCHEMA = {
		detection: [
			{ title: "SEC_MOTION", fields: [
				{ k: "motion.enabled", t: "bool", l: "F_MOTION_ENABLED" },
				{ k: "motion.sensitivity", t: "number", l: "F_SENSITIVITY", h: "H_SENSITIVITY", min: 0.1, max: 50, step: 0.1 },
				{ k: "motion.pixelThreshold", t: "number", l: "F_PIXEL_THRESHOLD", h: "H_PIXEL_THRESHOLD", min: 5, max: 150, step: 1 },
				{ k: "motion.minFrames", t: "number", l: "F_MIN_FRAMES", min: 1, max: 20, step: 1 },
				{ k: "motion.interval", t: "number", l: "F_MOTION_INTERVAL", min: 100, max: 5000, step: 50 }
			] },
			{ title: "SEC_RECOGNITION", fields: [
				{ k: "recognition.enabled", t: "bool", l: "F_RECOG_ENABLED" },
				{ k: "recognition.detector", t: "select", l: "F_DETECTOR", options: [["tiny", "Tiny Face Detector"], ["ssd", "SSD MobileNet v1"]] },
				{ k: "recognition.inputSize", t: "select", l: "F_INPUT_SIZE", num: true, options: [[160, "160"], [224, "224"], [320, "320"], [416, "416"], [512, "512"], [608, "608"]] },
				{ k: "recognition.minConfidence", t: "number", l: "F_MIN_CONFIDENCE", min: 0.1, max: 0.99, step: 0.05 },
				{ k: "recognition.matchThreshold", t: "number", l: "F_MATCH_THRESHOLD", h: "H_MATCH_THRESHOLD", min: 0.2, max: 0.9, step: 0.01 },
				{ k: "recognition.interval", t: "number", l: "F_RECOG_INTERVAL", min: 200, max: 30000, step: 100 },
				{ k: "recognition.onlyAfterMotion", t: "bool", l: "F_ONLY_AFTER_MOTION" },
				{ k: "recognition.motionWindow", t: "number", l: "F_MOTION_WINDOW", min: 1, max: 600, step: 1 },
				{ k: "recognition.presenceTimeout", t: "number", l: "F_PRESENCE_TIMEOUT", h: "H_PRESENCE_TIMEOUT", min: 5, max: 3600, step: 5 }
			] },
			{ title: "SEC_CAMERA", fields: [
				{ k: "camera.source", t: "select", l: "F_CAMERA_SOURCE", h: "H_CAMERA_SOURCE", options: [["auto", "SRC_AUTO"], ["rpicam", "SRC_RPICAM"], ["browser", "SRC_BROWSER"]] },
				{ k: "camera.deviceId", t: "camera", l: "F_CAMERA_DEVICE" },
				{ k: "camera.width", t: "number", l: "F_WIDTH", min: 160, max: 1920, step: 1 },
				{ k: "camera.height", t: "number", l: "F_HEIGHT", min: 120, max: 1080, step: 1 }
			] }
		],
		display: [
			{ title: "SEC_DISPLAY", fields: [
				{ k: "display.hideModulesWhenNobody", t: "bool", l: "F_HIDE_MODULES", h: "H_HIDE_MODULES" },
				{ k: "display.showForUnknownFaces", t: "bool", l: "F_SHOW_UNKNOWN" },
				{ k: "display.alwaysVisible", t: "list", l: "F_ALWAYS_VISIBLE", h: "H_ALWAYS_VISIBLE" },
				{ k: "display.animationSpeed", t: "number", l: "F_ANIMATION_SPEED", min: 0, max: 10000, step: 100 },
				{ k: "display.showGreeting", t: "bool", l: "F_SHOW_GREETING" },
				{ k: "display.greetingDuration", t: "number", l: "F_GREETING_DURATION", min: 1, max: 600, step: 1 },
				{ k: "display.showStatus", t: "bool", l: "F_SHOW_STATUS" },
				{ k: "display.showPreview", t: "bool", l: "F_SHOW_PREVIEW" }
			] },
			{ title: "SEC_MODULES", custom: "modules" }
		],
		holiday: [
			{ title: "SEC_HOLIDAY", fields: [
				{ k: "holiday.enabled", t: "bool", l: "F_HOLIDAY_ENABLED", h: "H_HOLIDAY_ENABLED" },
				{ k: "holiday.schedule", t: "ranges", l: "F_SCHEDULE" },
				{ k: "holiday.alertOnMotion", t: "bool", l: "F_ALERT_MOTION" },
				{ k: "holiday.alertOnUnknownFace", t: "bool", l: "F_ALERT_UNKNOWN" },
				{ k: "holiday.ignoreWhenRecognized", t: "bool", l: "F_IGNORE_RECOGNIZED", h: "H_IGNORE_RECOGNIZED" },
				{ k: "holiday.alertDelay", t: "number", l: "F_ALERT_DELAY", min: 0, max: 60, step: 1 },
				{ k: "holiday.cooldownMinutes", t: "number", l: "F_COOLDOWN", min: 0, max: 1440, step: 1 },
				{ k: "holiday.attachSnapshot", t: "bool", l: "F_ATTACH" }
			] }
		],
		email: [
			{ title: "SEC_EMAIL", fields: [
				{ k: "email.enabled", t: "bool", l: "F_EMAIL_ENABLED" },
				{ k: "email.host", t: "text", l: "F_SMTP_HOST", placeholder: "smtp.example.com" },
				{ k: "email.port", t: "number", l: "F_SMTP_PORT", min: 1, max: 65535, step: 1 },
				{ k: "email.secure", t: "bool", l: "F_SMTP_SECURE", h: "H_SMTP_SECURE" },
				{ k: "email.user", t: "text", l: "F_SMTP_USER" },
				{ k: "email.pass", t: "password", l: "F_SMTP_PASS" },
				{ k: "email.from", t: "text", l: "F_FROM_ADDR" },
				{ k: "email.to", t: "text", l: "F_TO_ADDR", h: "H_TO_ADDR" },
				{ k: "email.subjectPrefix", t: "text", l: "F_SUBJECT_PREFIX" },
				{ k: "language", t: "language", l: "F_EMAIL_LANGUAGE" }
			], after: "testEmail" }
		],
		security: [
			{ title: "SEC_SECURITY", fields: [
				{ k: "admin.password", t: "password", l: "F_ADMIN_PASSWORD", h: "H_ADMIN_PASSWORD" }
			] },
			{ title: "SEC_TOKEN", custom: "token" }
		]
	};

	// ------------------------------------------------------------------ state
	let T = {};
	let info = { languages: ["en"], mirrorLanguage: "en" };
	let saved = null; // settings as stored on the server
	let form = null; // settings being edited
	let defaults = {};
	let status = null;
	let persons = [];
	let uploadTarget = null;

	// ------------------------------------------------------------------ utils
	const $ = (sel, root = document) => root.querySelector(sel);
	const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
	const clone = (v) => JSON.parse(JSON.stringify(v));

	function t (key, vars = {}) {
		const s = T[key] !== undefined ? T[key] : key;
		return String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
	}

	function el (tag, attrs = {}, ...children) {
		const e = document.createElement(tag);
		for (const [k, v] of Object.entries(attrs)) {
			if (v === undefined || v === null || v === false) continue;
			if (k === "class") e.className = v;
			else if (k === "text") e.textContent = v;
			else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
			else if (k in e && typeof v !== "string") e[k] = v;
			else e.setAttribute(k, v === true ? "" : v);
		}
		for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : String(c));
		return e;
	}

	const getPath = (obj, p) => p.split(".").reduce((o, k) => (o ? o[k] : undefined), obj);
	function setPath (obj, p, v) {
		const keys = p.split(".");
		const last = keys.pop();
		keys.reduce((o, k) => (o[k] = o[k] || {}), obj)[last] = v;
	}

	async function api (path, opts = {}) {
		const res = await fetch(`${API}${path}`, {
			method: opts.method || "GET",
			headers: opts.body ? { "Content-Type": "application/json" } : {},
			body: opts.body ? JSON.stringify(opts.body) : undefined,
			credentials: "same-origin"
		});
		const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
		if (res.status === 401 && data && data.code === "ERR_AUTH") {
			location.reload(); // token revoked / changed -> show login page
		}
		if (!res.ok) {
			const err = new Error((data && data.error) || res.statusText);
			err.code = data && data.code;
			err.status = res.status;
			throw err;
		}
		return data;
	}

	let toastTimer;
	function toast (msg, bad = false) {
		const box = $("#toast");
		box.textContent = msg;
		box.className = `toast${bad ? " bad" : ""}`;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => box.classList.add("hidden"), 4000);
	}

	function errorText (e) {
		if (e.code === "ERR_OFFLINE") return t("ERR_OFFLINE");
		if (e.status === 422) return t("P_NO_FACE_FOUND");
		if (e.status === 409) return t("ERR_NAME_EXISTS");
		return t("ERR_GENERIC", { msg: e.message });
	}

	const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString(currentLang()) : t("ST_NEVER"));
	// alert files are named after their UTC time: 2026-12-21T12-37-26-123Z.jpg
	const alertTime = (file) => {
		const ms = Date.parse(file.replace(/^(.+T\d\d)-(\d\d)-(\d\d)-(\d+Z)\.jpg$/, "$1:$2:$3.$4"));
		return Number.isNaN(ms) ? file : fmtTime(ms);
	};
	const ago = (ms) => {
		if (!ms) return t("ST_NEVER");
		const s = Math.round((Date.now() - ms) / 1000);
		if (s < 60) return t("AGO_SECONDS", { n: s });
		if (s < 3600) return t("AGO_MINUTES", { n: Math.round(s / 60) });
		return fmtTime(ms);
	};

	// ------------------------------------------------------------------ i18n
	function currentLang () {
		return localStorage.getItem("md_lang") || (saved && saved.language) || info.mirrorLanguage || navigator.language.slice(0, 2) || "en";
	}

	async function loadLanguage (lang) {
		T = await api(`/translations/${encodeURIComponent(lang)}`);
		document.documentElement.lang = lang;
		$$("[data-t]").forEach((e) => {
			e.textContent = t(e.dataset.t);
		});
		$$("[data-tp]").forEach((e) => {
			e.placeholder = t(e.dataset.tp);
		});
		document.title = `MMM-MotionDetect – ${t("TITLE")}`;
		renderLangSelect();
		if (form) renderSettings();
		renderPersons();
		renderStatus();
		loadEvents();
	}

	const LANG_NAMES = { en: "English", de: "Deutsch", fr: "Français", es: "Español", it: "Italiano", nl: "Nederlands" };

	function renderLangSelect () {
		const sel = $("#lang");
		sel.replaceChildren(...info.languages.map((l) => el("option", { value: l, text: LANG_NAMES[l] || l, selected: l === currentLang() })));
	}

	// ------------------------------------------------------------------ tabs
	function showTab (name) {
		$$("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
		$$("main section").forEach((s) => s.classList.toggle("active", s.dataset.panel === name));
		location.hash = name;
		if (name === "status") loadEvents();
	}

	// ------------------------------------------------------------------ settings forms
	function renderSettings () {
		for (const [panel, sections] of Object.entries(SCHEMA)) {
			const root = $(`section[data-panel="${panel}"]`);
			root.replaceChildren(...sections.map((sec) => {
				const card = el("div", { class: "card" }, el("h2", { text: t(sec.title) }));
				if (sec.custom === "modules") {
					card.append(el("p", { class: "hint", text: t("H_MODULES") }), el("div", { id: "modulesTable" }));
				} else if (sec.custom === "token") {
					card.append(el("div", { id: "tokenBox" }));
				} else {
					sec.fields.forEach((f) => card.append(renderField(f)));
				}
				if (sec.after === "testEmail") {
					card.append(el("div", { class: "row" }, el("button", { text: t("TEST_EMAIL"), onclick: testEmail })));
				}
				return card;
			}));
		}
		renderModulesTable();
		renderToken();
		updateSaveBar();
	}

	// ------------------------------------------------------------------ access token
	let newToken = null; // shown only right after it was generated

	function tokenLink (token) {
		return `${location.origin}${ROOT}/motiondetect?token=${encodeURIComponent(token)}`;
	}

	function copyButton (text) {
		return el("button", { class: "small", text: t("TOKEN_COPY"), onclick: async () => {
			try {
				await navigator.clipboard.writeText(text);
				toast(t("TOKEN_COPIED"));
			} catch {
				prompt(t("TOKEN_COPY"), text); // clipboard API needs https or localhost
			}
		} });
	}

	function renderToken () {
		const box = $("#tokenBox");
		if (!box || !saved) return;
		const active = Boolean(saved.admin.token);
		const parts = [
			el("p", { class: "hint", text: t("H_TOKEN") }),
			el("div", { class: "row" },
				el("span", { class: `badge ${active ? "ok" : ""}`, text: active ? t("TOKEN_ACTIVE") : t("TOKEN_NONE") }),
				el("button", { class: active ? "" : "primary", text: active ? t("TOKEN_REGENERATE") : t("TOKEN_GENERATE"), onclick: generateToken }),
				active ? el("button", { class: "danger", text: t("TOKEN_REVOKE"), onclick: revokeToken }) : null)
		];
		if (newToken) {
			const link = tokenLink(newToken);
			parts.push(el("div", { class: "token-new" },
				el("p", { class: "warn", text: t("TOKEN_SHOWN_ONCE") }),
				el("label", { text: t("TOKEN_LINK") }),
				el("div", { class: "row" }, el("input", { type: "text", readOnly: true, value: link, class: "mono", onfocus: (e) => e.target.select() }), copyButton(link)),
				el("label", { text: t("TOKEN") }),
				el("div", { class: "row" }, el("input", { type: "text", readOnly: true, value: newToken, class: "mono", onfocus: (e) => e.target.select() }), copyButton(newToken)),
				el("p", { class: "hint", text: t("H_TOKEN_API") }),
				el("pre", { class: "mono", text: `curl -H "Authorization: Bearer ${newToken}" ${location.origin}${API}/status` })));
		}
		box.replaceChildren(...parts);
	}

	async function generateToken () {
		if (saved.admin.token && !confirm(t("TOKEN_REGENERATE_CONFIRM"))) return;
		try {
			const r = await api("/token", { method: "POST", body: {} });
			newToken = r.token;
			saved.admin.token = MASK;
			form.admin.token = MASK;
			renderToken();
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	async function revokeToken () {
		const confirmKey = saved.admin.password ? "TOKEN_REVOKE_CONFIRM" : "TOKEN_REVOKE_CONFIRM_OPEN";
		if (!confirm(t(confirmKey))) return;
		try {
			await api("/token", { method: "DELETE" });
			newToken = null;
			saved.admin.token = "";
			form.admin.token = "";
			renderToken();
			toast(t("TOKEN_REVOKED"));
			// without password the page is open now; with password the browser asks for it
			if (saved.admin.password) setTimeout(() => location.reload(), 1200);
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	function renderField (f) {
		const id = `f_${f.k.replace(/\./g, "_")}`;
		const value = getPath(form, f.k);
		const def = getPath(defaults, f.k);
		const onChange = (v) => {
			setPath(form, f.k, v);
			updateSaveBar();
		};
		let input;
		switch (f.t) {
			case "bool":
				input = el("input", { type: "checkbox", id, checked: Boolean(value), onchange: (e) => onChange(e.target.checked) });
				break;
			case "number":
				input = el("span", {},
					el("input", { type: "number", id, value: value, min: f.min, max: f.max, step: f.step || "any",
						oninput: (e) => e.target.value !== "" && onChange(Number(e.target.value)) }),
					el("span", { class: "default", text: `${t("DEFAULT")}: ${def}` }));
				break;
			case "select":
				input = el("select", { id, onchange: (e) => onChange(f.num ? Number(e.target.value) : e.target.value) },
					f.options.map(([v, label]) => el("option", { value: v, text: t(label), selected: String(v) === String(value) })));
				break;
			case "camera": {
				const devices = (status && status.status && status.status.devices) || [];
				const opts = [["", t("F_DEFAULT_DEVICE")], ...devices.map((d, i) => [d.deviceId, d.label || `Camera ${i + 1}`])];
				if (value && !devices.some((d) => d.deviceId === value)) opts.push([value, value]);
				input = el("select", { id, class: "wide", onchange: (e) => onChange(e.target.value) },
					opts.map(([v, label]) => el("option", { value: v, text: label, selected: v === value })));
				break;
			}
			case "language": {
				const opts = [["", t("MIRROR_DEFAULT")], ...info.languages.map((l) => [l, LANG_NAMES[l] || l])];
				input = el("select", { id, onchange: (e) => onChange(e.target.value) },
					opts.map(([v, label]) => el("option", { value: v, text: label, selected: v === (value || "") })));
				break;
			}
			case "list":
				input = el("input", { type: "text", id, value: (value || []).join(", "), placeholder: "clock, weather",
					oninput: (e) => onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean)) });
				break;
			case "password":
				input = el("input", { type: "password", id, value: value || "", autocomplete: "new-password",
					onfocus: (e) => e.target.value === MASK && e.target.select(),
					oninput: (e) => onChange(e.target.value) });
				break;
			case "ranges":
				input = renderRanges(f, value || [], onChange);
				break;
			default:
				input = el("input", { type: "text", id, value: value || "", placeholder: f.placeholder, oninput: (e) => onChange(e.target.value) });
		}
		return el("div", { class: "field" },
			el("label", { for: id, text: t(f.l) }),
			input,
			f.h ? el("p", { class: "hint", text: t(f.h) }) : null);
	}

	function renderRanges (f, ranges, onChange) {
		const wrap = el("div", { class: "ranges" });
		const draw = () => {
			wrap.replaceChildren(
				...ranges.map((r, i) => el("div", { class: "range" },
					el("span", { text: t("F_FROM") }),
					el("input", { type: "date", value: r.from, onchange: (e) => { r.from = e.target.value; onChange(ranges.filter((x) => x.from && x.to)); } }),
					el("span", { text: t("F_TO") }),
					el("input", { type: "date", value: r.to, onchange: (e) => { r.to = e.target.value; onChange(ranges.filter((x) => x.from && x.to)); } }),
					el("button", { class: "small danger", text: "✕", title: t("DELETE"), onclick: () => { ranges.splice(i, 1); onChange(ranges.filter((x) => x.from && x.to)); draw(); } }))),
				el("button", { class: "small", text: `+ ${t("ADD_RANGE")}`, onclick: () => {
					const d = new Date().toISOString().slice(0, 10);
					ranges.push({ from: d, to: d });
					onChange(ranges.filter((x) => x.from && x.to));
					draw();
				} }));
		};
		ranges = clone(ranges);
		draw();
		return wrap;
	}

	function renderModulesTable () {
		const box = $("#modulesTable");
		if (!box || !form) return;
		const mods = (status && status.status && status.status.modules) || [];
		if (!mods.length) {
			box.replaceChildren(el("p", { class: "hint", text: t("ERR_OFFLINE") }));
			return;
		}
		const slugs = new Map(persons.map((p) => [p.slug, p.name]));
		const always = (form.display.alwaysVisible || []).map((s) => s.toLowerCase());
		const rows = mods.map((m) => {
			const classes = String(m.classes || "").toLowerCase().split(/\s+/);
			let rule;
			if (!form.display.hideModulesWhenNobody || always.includes(m.name.toLowerCase()) || classes.includes("md-always")) rule = t("RULE_ALWAYS");
			else {
				const names = classes.filter((c) => c.startsWith("md-") && slugs.has(c.slice(3))).map((c) => slugs.get(c.slice(3)));
				rule = names.length ? t("RULE_PERSONS", { names: names.join(", ") }) : t("RULE_ANYONE");
			}
			return el("tr", {},
				el("td", { text: m.name }),
				el("td", { text: m.position || "–" }),
				el("td", { text: rule }),
				el("td", {}, el("span", { class: `badge ${m.hidden ? "" : "ok"}`, text: m.hidden ? t("STATE_HIDDEN") : t("STATE_VISIBLE") })));
		});
		box.replaceChildren(el("table", {},
			el("thead", {}, el("tr", {}, ["M_NAME", "M_POSITION", "M_RULE", "M_STATE"].map((k) => el("th", { text: t(k) })))),
			el("tbody", {}, rows)));
	}

	const dirty = () => JSON.stringify(form) !== JSON.stringify(saved);

	function updateSaveBar () {
		$("#saveBar").classList.toggle("hidden", !dirty());
	}

	async function save () {
		try {
			const r = await api("/settings", { method: "POST", body: { settings: form } });
			saved = r.settings;
			form = clone(saved);
			renderSettings();
			toast(t("SAVED"));
		} catch (e) {
			toast(`${t("SAVE_FAILED")}: ${errorText(e)}`, true);
		}
	}

	async function resetSettings () {
		if (!confirm(t("RESET_CONFIRM"))) return;
		try {
			const r = await api("/settings/reset", { method: "POST", body: {} });
			saved = r.settings;
			form = clone(saved);
			renderSettings();
			toast(t("SAVED"));
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	async function testEmail (ev) {
		const btn = ev.target;
		btn.disabled = true;
		try {
			await api("/test-email", { method: "POST", body: { email: form.email } });
			toast(t("TEST_EMAIL_OK"));
		} catch (e) {
			toast(`${t("TEST_EMAIL_FAIL")}: ${e.message}`, true);
		} finally {
			btn.disabled = false;
		}
	}

	// ------------------------------------------------------------------ status
	async function loadStatus () {
		try {
			status = await api("/status");
		} catch {
			status = null;
		}
		renderStatus();
	}

	function stat (k, v, extra) {
		return el("div", { class: "stat" }, el("div", { class: "k", text: k }), el("div", { class: "v" }, v), extra || null);
	}

	function renderStatus () {
		const online = status && status.online;
		const badge = $("#online");
		badge.textContent = online ? t("ONLINE") : t("OFFLINE");
		badge.className = `badge ${online ? "ok" : "bad"}`;
		if (!status) return;
		const s = status.status || {};
		const yes = (b) => el("span", { class: `badge ${b ? "ok" : "bad"}`, text: b ? t("OK") : t("NOT_READY") });
		const present = (s.present || []).map((p) => p.name).join(", ");
		const level = online ? s.motionLevel || 0 : 0;
		const sens = (saved && saved.motion.sensitivity) || 1;
		$("#statusGrid").replaceChildren(
			stat(t("ST_CAMERA"), online ? (s.cameraOk ? yes(true) : el("span", { class: "badge bad", text: s.error || t("NOT_READY") })) : "–"),
			stat(t("ST_FACEAPI"), online ? yes(s.faceApiReady) : "–"),
			stat(t("ST_MOTION_LEVEL"), `${level.toFixed(1)} %`,
				el("div", { class: "meter" }, el("div", { style: `width:${Math.min(100, (level / (sens * 2)) * 100)}%` }))),
			stat(t("ST_LAST_MOTION"), online ? ago(s.lastMotion) : "–"),
			stat(t("ST_PRESENT"), online ? present || t("ST_NOBODY") : "–"),
			stat(t("ST_HOLIDAY"), el("span", { class: `badge ${status.holidayActive ? "warn" : ""}`, text: status.holidayActive ? t("ON") : t("OFF") })),
			stat(t("ST_LAST_ALERT"), fmtTime(status.lastAlertAt)));

		const manual = saved && saved.holiday.enabled;
		$("#holidayToggle").textContent = manual ? t("HOLIDAY_STOP") : t("HOLIDAY_START");
		renderModulesTable();
	}

	async function toggleHoliday () {
		try {
			const enabled = !(saved && saved.holiday.enabled);
			await api("/holiday", { method: "POST", body: { enabled } });
			saved.holiday.enabled = enabled;
			form.holiday.enabled = enabled;
			renderSettings();
			await loadStatus();
			loadEvents();
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	async function liveView () {
		const btn = $("#liveBtn");
		btn.disabled = true;
		try {
			const r = await api("/capture", { method: "POST", body: {} });
			$("#live").classList.remove("hidden");
			$("#liveImg").src = r.image;
			$("#liveBoxes").replaceChildren(...r.faces.map((f) => el("div", {
				class: `box${f.name ? " known" : ""}`,
				style: `left:${(f.box.x / r.width) * 100}%;top:${(f.box.y / r.height) * 100}%;width:${(f.box.width / r.width) * 100}%;height:${(f.box.height / r.height) * 100}%`
			}, el("span", { text: f.name ? `${f.name} (${f.distance})` : t("UNKNOWN") }))));
			if (!r.faceApiReady) toast(t("ST_FACEAPI") + ": " + t("NOT_READY"), true);
		} catch (e) {
			toast(errorText(e), true);
		} finally {
			btn.disabled = false;
		}
	}

	async function loadEvents () {
		try {
			const [events, alerts] = await Promise.all([api("/events"), api("/alerts")]);
			$("#events").replaceChildren(...(events.length
				? events.slice(0, 100).map((e) => el("li", {},
					el("time", { text: fmtTime(e.time) }),
					el("span", { text: t(`EV_${e.type}`, { name: e.name || "", reason: e.reason ? t(`REASON_${e.reason}`) : "", error: e.error || "" }) })))
				: [el("li", { class: "hint", text: t("NO_EVENTS") })]));
			$("#alerts").replaceChildren(...(alerts.length
				? alerts.slice(0, 24).map((f) => el("a", { href: `${API}/alerts/${encodeURIComponent(f)}`, target: "_blank" },
					el("img", { src: `${API}/alerts/${encodeURIComponent(f)}`, loading: "lazy", alt: f }),
					el("div", { class: "cap", text: alertTime(f) })))
				: [el("p", { class: "hint", text: t("NO_ALERTS") })]));
		} catch {
			/* offline / not authorised */
		}
	}

	// ------------------------------------------------------------------ persons
	async function loadPersons () {
		persons = await api("/persons");
		renderPersons();
	}

	function renderPersons () {
		const root = $("#persons");
		if (!root) return;
		if (!persons.length) {
			root.replaceChildren(el("div", { class: "card hint", text: t("P_NONE") }));
			return;
		}
		root.replaceChildren(...persons.map((p) => el("div", { class: "card" },
			el("div", { class: "person-head" },
				el("h2", { text: p.name }),
				el("button", { class: "small", text: t("P_UPLOAD"), onclick: () => { uploadTarget = p; $("#fileInput").click(); } }),
				el("button", { class: "small", text: t("P_CAPTURE"), onclick: (e) => captureFace(p, e.target) }),
				el("button", { class: "small", text: t("P_RENAME"), onclick: () => renamePerson(p) }),
				el("button", { class: "small danger", text: t("P_DELETE"), onclick: () => deletePerson(p) })),
			el("p", { class: "hint" },
				`${t("P_FACES", { n: p.faces.length })} · `,
				...splitClassHint(p.slug)),
			el("div", { class: "faces" }, p.faces.length
				? p.faces.map((f) => el("div", { class: "face" },
					el("img", { src: `${API}/persons/${p.id}/faces/${f.id}`, loading: "lazy", alt: "" }),
					el("button", { title: t("DELETE"), text: "✕", onclick: () => deleteFace(p, f) })))
				: [el("span", { class: "hint", text: t("P_NO_FACES") })]))));
	}

	function splitClassHint (slug) {
		const parts = t("P_CLASS_HINT").split("{cls}");
		return parts.flatMap((part, i) => (i ? [el("code", { text: `md-${slug}` }), part] : [part]));
	}

	async function addPerson (ev) {
		ev.preventDefault();
		const input = $("#newName");
		try {
			await api("/persons", { method: "POST", body: { name: input.value } });
			input.value = "";
			await loadPersons();
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	async function renamePerson (p) {
		const name = prompt(t("P_NAME"), p.name);
		if (!name || name === p.name) return;
		try {
			await api(`/persons/${p.id}`, { method: "PUT", body: { name } });
			await loadPersons();
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	async function deletePerson (p) {
		if (!confirm(t("P_DELETE_CONFIRM", { name: p.name }))) return;
		await api(`/persons/${p.id}`, { method: "DELETE" });
		await loadPersons();
	}

	async function deleteFace (p, f) {
		await api(`/persons/${p.id}/faces/${f.id}`, { method: "DELETE" });
		await loadPersons();
	}

	async function captureFace (p, btn) {
		btn.disabled = true;
		toast(t("P_PROCESSING"));
		try {
			const r = await api(`/persons/${p.id}/capture`, { method: "POST", body: {} });
			toast(t("P_ADDED_FACES", { n: r.added }));
			await loadPersons();
		} catch (e) {
			toast(errorText(e), true);
		} finally {
			btn.disabled = false;
		}
	}

	// face detection of uploaded photos happens here in the browser
	let faceApiPromise = null;
	function loadFaceApi () {
		if (!faceApiPromise) {
			faceApiPromise = new Promise((resolve, reject) => {
				const s = document.createElement("script");
				s.src = `${MODULE}/node_modules/@vladmandic/face-api/dist/face-api.js`;
				s.onload = resolve;
				s.onerror = () => reject(new Error("face-api.js not found – run npm install"));
				document.head.appendChild(s);
			}).then(async () => {
				const uri = `${MODULE}/node_modules/@vladmandic/face-api/model`;
				await faceapi.tf.ready();
				await faceapi.nets.ssdMobilenetv1.loadFromUri(uri);
				await faceapi.nets.faceLandmark68Net.loadFromUri(uri);
				await faceapi.nets.faceRecognitionNet.loadFromUri(uri);
			});
			faceApiPromise.catch(() => {
				faceApiPromise = null;
			});
		}
		return faceApiPromise;
	}

	function loadImage (file) {
		return new Promise((resolve, reject) => {
			const img = new Image();
			img.onload = () => resolve(img);
			img.onerror = reject;
			img.src = URL.createObjectURL(file);
		});
	}

	function cropFace (img, box) {
		const size = Math.max(box.width, box.height) * 1.4;
		const cx = box.x + box.width / 2;
		const cy = box.y + box.height / 2;
		const c = document.createElement("canvas");
		c.width = 160;
		c.height = 160;
		c.getContext("2d").drawImage(img, cx - size / 2, cy - size / 2, size, size, 0, 0, 160, 160);
		return c.toDataURL("image/jpeg", 0.9);
	}

	async function handleUpload (ev) {
		const files = [...ev.target.files];
		ev.target.value = "";
		const person = uploadTarget;
		if (!person || !files.length) return;
		toast(t("P_PROCESSING"));
		try {
			await loadFaceApi();
			const faces = [];
			let missing = 0;
			for (const file of files) {
				const img = await loadImage(file);
				// largest face in the photo
				const results = await faceapi.detectAllFaces(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
					.withFaceLandmarks().withFaceDescriptors();
				URL.revokeObjectURL(img.src);
				if (!results.length) {
					missing++;
					continue;
				}
				const best = results.sort((a, b) => b.detection.box.area - a.detection.box.area)[0];
				faces.push({ descriptor: Array.from(best.descriptor), image: cropFace(img, best.detection.box) });
			}
			if (faces.length) {
				await api(`/persons/${person.id}/faces`, { method: "POST", body: { faces } });
				await loadPersons();
			}
			toast(`${t("P_ADDED_FACES", { n: faces.length })}${missing ? ` · ${t("P_NO_FACE_IN", { n: missing })}` : ""}`, !faces.length);
		} catch (e) {
			toast(errorText(e), true);
		}
	}

	// ------------------------------------------------------------------ init
	async function init () {
		$$("#tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
		$("#lang").addEventListener("change", (e) => {
			localStorage.setItem("md_lang", e.target.value);
			loadLanguage(e.target.value);
		});
		$("#saveBtn").addEventListener("click", save);
		$("#resetBtn").addEventListener("click", resetSettings);
		$("#holidayToggle").addEventListener("click", toggleHoliday);
		$("#liveBtn").addEventListener("click", liveView);
		$("#clearEvents").addEventListener("click", async () => { await api("/events", { method: "DELETE" }); loadEvents(); });
		$("#clearAlerts").addEventListener("click", async () => { await api("/alerts", { method: "DELETE" }); loadEvents(); });
		$("#addPerson").addEventListener("submit", addPerson);
		$("#fileInput").addEventListener("change", handleUpload);
		window.addEventListener("beforeunload", (e) => {
			if (form && dirty()) e.preventDefault();
		});

		try {
			[info, { settings: saved, defaults }] = await Promise.all([api("/info"), api("/settings")]);
			form = clone(saved);
			await Promise.all([loadStatus(), loadPersons()]);
		} catch (e) {
			toast(errorText(e), true);
		}
		await loadLanguage(currentLang());
		const tabFromHash = () => {
			const hash = location.hash.slice(1);
			showTab(["status", "persons", ...Object.keys(SCHEMA)].includes(hash) ? hash : "status");
		};
		window.addEventListener("hashchange", tabFromHash);
		tabFromHash();

		setInterval(async () => {
			await loadStatus();
		}, 2000);
		setInterval(() => {
			if ($("section[data-panel=status]").classList.contains("active")) loadEvents();
		}, 10000);
	}

	init();
})();
