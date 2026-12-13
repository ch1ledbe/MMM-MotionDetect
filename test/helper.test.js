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
