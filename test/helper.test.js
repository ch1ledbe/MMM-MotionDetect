/* Integration test of node_helper.js with a stubbed MagicMirror environment */
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const Module = require("module");
const os = require("os");
const fs = require("fs");
const path = require("path");
const express = require("express");

// ---- stub MagicMirror's "node_helper" and "logger" modules
const origLoad = Module._load;
Module._load = function (request, ...rest) {
	if (request === "node_helper") return { create: (def) => def };
	if (request === "logger") return { log () {}, info () {}, warn () {}, error () {} };
	return origLoad.call(this, request, ...rest);
};

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-test-"));
process.env.MMM_MOTIONDETECT_DATA = dataDir;

const helper = Object.create(require("../node_helper.js"));
const sent = [];
let server, base;

before(async () => {
	const app = express();
	helper.expressApp = app;
	helper.path = path.join(__dirname, "..");
	helper.sendSocketNotification = (n, p) => {
		sent.push({ n, p });
		// fake mirror answering capture requests
		if (n === "CAPTURE_REQUEST") {
			setImmediate(() => helper.socketNotificationReceived("CAPTURE_RESULT", {
				requestId: p.requestId,
				image: "data:image/jpeg;base64,AAAA",
				width: 640, height: 480, faceApiReady: true,
				faces: [{ box: { x: 1, y: 1, width: 50, height: 50 }, descriptor: new Array(128).fill(0.1), thumbnail: "data:image/jpeg;base64,AAAA" }]
			}));
		}
	};
	helper.start();
	await new Promise((r) => { server = app.listen(0, r); });
	base = `http://127.0.0.1:${server.address().port}/motiondetect/api`;
});

after(() => {
	clearTimeout(helper.eventSaveTimer);
	server.close();
	fs.rmSync(dataDir, { recursive: true, force: true });
});

const req = async (p, opts = {}, auth) => {
	const headers = opts.body ? { "content-type": "application/json" } : {};
	if (auth) headers.authorization = `Basic ${Buffer.from(`x:${auth}`).toString("base64")}`;
	const r = await fetch(base + p, { method: opts.method || "GET", headers, body: opts.body && JSON.stringify(opts.body) });
	const ct = r.headers.get("content-type") || "";
	return { status: r.status, body: ct.includes("json") ? await r.json() : await r.text() };
};

test("INIT merges config.js with defaults and broadcasts settings without secrets", () => {
	helper.socketNotificationReceived("INIT", { config: { motion: { sensitivity: 3 }, email: { pass: "secret" }, foo: 1 }, language: "de" });
	const s = sent.filter((x) => x.n === "SETTINGS").pop().p.settings;
	assert.strictEqual(s.motion.sensitivity, 3);
	assert.strictEqual(s.motion.interval, 250);
	assert.strictEqual(s.email, undefined);
	assert.strictEqual(s.admin, undefined);
	assert.strictEqual(s.foo, undefined);
});

test("GUI page and translations are served", async () => {
	const r = await fetch(base.replace("/api", ""));
	assert.strictEqual(r.status, 200);
	assert.match(await r.text(), /admin\.js/);
	const t = await req("/translations/de");
	assert.strictEqual(t.body.TAB_PERSONS, "Personen");
	const fallback = await req("/translations/xx");
	assert.strictEqual(fallback.body.TAB_PERSONS, "Persons");
});

test("settings are masked, saved as diff, and keep masked password", async () => {
	let r = await req("/settings");
	assert.strictEqual(r.body.settings.email.pass, "********");
	assert.strictEqual(r.body.settings.motion.sensitivity, 3);
	const settings = r.body.settings;
	settings.recognition.matchThreshold = "0.45";
	settings.holiday.schedule = [{ from: "2027-01-10", to: "2027-01-01" }, { from: "bad", to: "x" }];
	r = await req("/settings", { method: "POST", body: { settings } });
	assert.strictEqual(r.status, 200);
	const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
	assert.deepStrictEqual(stored, { recognition: { matchThreshold: 0.45 }, holiday: { schedule: [{ from: "2027-01-01", to: "2027-01-10" }] } });
	assert.strictEqual(helper.getSettings().email.pass, "secret");
});

test("admin password protects the API", async () => {
	const s = (await req("/settings")).body.settings;
	s.admin.password = "pw123";
	await req("/settings", { method: "POST", body: { settings: s } });
	assert.match(helper.getSettings().admin.password, /^scrypt\$/);
	assert.strictEqual((await req("/settings")).status, 401);
	assert.strictEqual((await req("/settings", {}, "wrong")).status, 401);
	const ok = await req("/settings", {}, "pw123");
	assert.strictEqual(ok.status, 200);
	assert.strictEqual(ok.body.settings.admin.password, "********");
	// translations stay public (no secrets)
	assert.strictEqual((await req("/translations/en")).status, 200);
});

test("persons: create, duplicate, faces, capture, delete", async () => {
	const pw = "pw123";
	let r = await req("/persons", { method: "POST", body: { name: "Anna-Lena Müller" } }, pw);
	assert.strictEqual(r.body.slug, "anna-lena-muller");
	const id = r.body.id;
	assert.strictEqual((await req("/persons", { method: "POST", body: { name: "anna lena muller" } }, pw)).status, 409);
	assert.strictEqual((await req(`/persons/${id}/faces`, { method: "POST", body: { descriptor: [1, 2] } }, pw)).status, 400);
	r = await req(`/persons/${id}/faces`, { method: "POST", body: { faces: [{ descriptor: new Array(128).fill(0.5), image: "data:image/jpeg;base64,AAAA" }] } }, pw);
	assert.strictEqual(r.body.added, 1);

	// capture needs an online mirror
	assert.strictEqual((await req(`/persons/${id}/capture`, { method: "POST", body: {} }, pw)).status, 503);
	helper.socketNotificationReceived("STATUS", { cameraOk: true });
	r = await req(`/persons/${id}/capture`, { method: "POST", body: {} }, pw);
	assert.strictEqual(r.body.person.faces.length, 2);

	const live = await req("/capture", { method: "POST", body: {} }, pw);
	assert.strictEqual(live.body.faces[0].descriptor, undefined);

	const persons = sent.filter((x) => x.n === "SETTINGS").pop().p.persons;
	assert.strictEqual(persons[0].descriptors.length, 2);

	const faceId = r.body.person.faces[0].id;
	const img = await fetch(`${base}/persons/${id}/faces/${faceId}`, { headers: { authorization: `Basic ${Buffer.from(`x:${pw}`).toString("base64")}` } });
	assert.strictEqual(img.status, 200);

	assert.strictEqual((await req(`/persons/${id}`, { method: "DELETE" }, pw)).status, 200);
	assert.strictEqual((await req("/persons", {}, pw)).body.length, 0);
	assert.ok(!fs.existsSync(path.join(dataDir, "faces", id)));
});

test("alerts only in holiday mode, with cooldown", async () => {
	await helper.handleAlert({ type: "motion", image: "data:image/jpeg;base64,AAAA" });
	assert.strictEqual(helper.listAlerts().length, 0);
	helper.socketNotificationReceived("SET_HOLIDAY", true);
	assert.strictEqual(helper.getSettings().holiday.enabled, true);
	await helper.handleAlert({ type: "unknown_face", image: "data:image/jpeg;base64,AAAA" });
	assert.strictEqual(helper.listAlerts().length, 1);
	await helper.handleAlert({ type: "motion" });
	assert.strictEqual(helper.events[0].type, "cooldown");
	const ev = helper.events.find((e) => e.type === "alert");
	assert.strictEqual(ev.reason, "unknown_face");
});

test("scheduled holidays", () => {
	const { isHolidayActive } = require("../lib/utils");
	const d = new Date(2026, 11, 24);
	assert.ok(isHolidayActive({ enabled: false, schedule: [{ from: "2026-12-20", to: "2027-01-06" }] }, d));
	assert.ok(!isHolidayActive({ enabled: false, schedule: [{ from: "2026-12-25", to: "2027-01-06" }] }, d));
});

test("reset keeps the GUI password", async () => {
	const r = await req("/settings/reset", { method: "POST", body: {} }, "pw123");
	assert.strictEqual(r.status, 200);
	assert.strictEqual(helper.getSettings().recognition.matchThreshold, 0.5);
	assert.strictEqual((await req("/settings")).status, 401);
});

// ---- access token -------------------------------------------------------------

const raw = (url, headers = {}, opts = {}) => fetch(url, { redirect: "manual", headers, ...opts });
const gui = () => base.replace("/api", "");
let token;

test("token: generate (stored as hash), sets cookie, masked in settings", async () => {
	const r = await fetch(`${base}/token`, { method: "POST", headers: { authorization: `Basic ${Buffer.from("x:pw123").toString("base64")}`, "content-type": "application/json" }, body: "{}" });
	assert.strictEqual(r.status, 200);
	token = (await r.json()).token;
	assert.match(token, /^[\w-]{32}$/);
	assert.match(r.headers.get("set-cookie"), /^md_token=[\w-]+; Max-Age=\d+; Path=\/motiondetect; HttpOnly; SameSite=Lax/);
	const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8")).admin.token;
	assert.match(stored, /^sha256\$[0-9a-f]{64}$/);
	assert.ok(!stored.includes(token));
	const s = await raw(`${base}/settings`, { authorization: `Bearer ${token}` });
	assert.strictEqual((await s.json()).settings.admin.token, "********");
});

test("token: accepted as Bearer, X-MotionDetect-Token, cookie and query; wrong token rejected", async () => {
	assert.strictEqual((await raw(`${base}/status`, { authorization: `Bearer ${token}` })).status, 200);
	assert.strictEqual((await raw(`${base}/status`, { "x-motiondetect-token": token })).status, 200);
	assert.strictEqual((await raw(`${base}/status`, { cookie: `other=1; md_token=${token}` })).status, 200);
	assert.strictEqual((await raw(`${base}/status?token=${token}`)).status, 200);
	const bad = await raw(`${base}/status`, { authorization: "Bearer nope" });
	assert.strictEqual(bad.status, 401);
	assert.strictEqual((await bad.json()).code, "ERR_AUTH");
	helper.failures.clear();
});

test("token: link sets cookie and redirects; login page for missing/invalid token", async () => {
	const r = await raw(`${gui()}?token=${token}`);
	assert.strictEqual(r.status, 303);
	assert.strictEqual(r.headers.get("location"), "motiondetect");
	assert.match(r.headers.get("set-cookie"), /md_token=/);
	const page = await raw(gui(), { cookie: `md_token=${token}` });
	assert.strictEqual(page.status, 200);
	assert.match(await page.text(), /admin\.js/);
	const login = await raw(gui());
	assert.strictEqual(login.status, 401);
	assert.match(login.headers.get("www-authenticate"), /Basic/); // password is set as well
	assert.match(await login.text(), /name="token"/);
	const invalid = await raw(`${gui()}?token=wrong`);
	assert.match(await invalid.text(), /Ungültiges Token/); // mirror language is German here
	helper.failures.clear();
});

test("token: saving settings keeps the token, reset keeps the token", async () => {
	const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const s = await (await raw(`${base}/settings`, auth)).json();
	s.settings.admin.token = "hacked";
	await raw(`${base}/settings`, auth, { method: "POST", body: JSON.stringify({ settings: s.settings }) });
	assert.strictEqual((await raw(`${base}/status`, auth)).status, 200);
	await raw(`${base}/settings/reset`, auth, { method: "POST", body: "{}" });
	assert.strictEqual((await raw(`${base}/status`, auth)).status, 200);
});

test("token: revoke clears cookie, token stops working, password still works", async () => {
	const r = await raw(`${base}/token`, { authorization: `Bearer ${token}` }, { method: "DELETE" });
	assert.strictEqual(r.status, 200);
	assert.match(r.headers.get("set-cookie"), /md_token=; Max-Age=0/);
	assert.strictEqual((await raw(`${base}/status`, { authorization: `Bearer ${token}` })).status, 401);
	assert.strictEqual((await req("/status", {}, "pw123")).status, 200);
	helper.failures.clear();
});

test("token: plain text token from config.js works and can be revoked in the GUI", async () => {
	helper.socketNotificationReceived("INIT", { config: { admin: { token: "from-config-js" } }, language: "en" });
	assert.strictEqual((await raw(`${base}/status`, { authorization: "Bearer from-config-js" })).status, 200);
	await raw(`${base}/token`, { authorization: "Bearer from-config-js" }, { method: "DELETE" });
	assert.strictEqual((await raw(`${base}/status`, { authorization: "Bearer from-config-js" })).status, 401);
	helper.overrides = {}; // like "reset" of the GUI token
	assert.strictEqual((await raw(`${base}/status`, { authorization: "Bearer from-config-js" })).status, 200);
	helper.failures.clear();
});

test("lockout after 10 failed attempts", async () => {
	for (let i = 0; i < 10; i++) await raw(`${base}/status`, { authorization: "Bearer wrong" });
	const r = await raw(`${base}/status`, { authorization: "Bearer from-config-js" });
	assert.strictEqual(r.status, 429);
	helper.failures.clear();
	assert.strictEqual((await raw(`${base}/status`, { authorization: "Bearer from-config-js" })).status, 200);
});

test("Pi camera frames are only served to the mirror itself", async () => {
	helper.piCamera = { getFrame: async () => ({ frame: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }), stop () {} };
	const ok = await raw(`${gui()}/camera.jpg`);
	assert.strictEqual(ok.status, 200);
	assert.strictEqual(ok.headers.get("content-type"), "image/jpeg");
	assert.strictEqual((await ok.arrayBuffer()).byteLength, 4);
	assert.strictEqual((await raw(`${gui()}/camera.jpg`, { "x-forwarded-for": "192.168.1.5" })).status, 403);
	helper.piCamera.getFrame = async () => ({ missing: true });
	assert.strictEqual((await raw(`${gui()}/camera.jpg`)).status, 404);
	helper.piCamera.getFrame = async () => ({ error: "busy" });
	assert.strictEqual((await raw(`${gui()}/camera.jpg`)).status, 500);
});
