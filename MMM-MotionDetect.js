/* global Module, Log, MM, config, faceapi */

/*
 * MMM-MotionDetect
 *
 * - recognizes people with the camera (face-api.js, runs in the mirror's browser)
 * - shows the other modules only while a known person is in front of the mirror
 *   (optionally per person via the CSS classes "md-<name>" / "md-always")
 * - detects motion and sends alert e-mails while holiday mode is active
 * - is configured in config.js and / or the web GUI at http://<mirror>:8080/motiondetect
 *
 * All default values live in lib/defaults.js. The node_helper merges them with
 * config.js and the web GUI settings and sends the effective settings back.
 */
Module.register("MMM-MotionDetect", {
	defaults: {},

	requiresVersion: "2.20.0",

	getScripts () {
		return [this.file("node_modules/@vladmandic/face-api/dist/face-api.js")];
	},

	getStyles () {
		return [this.file("MMM-MotionDetect.css")];
	},

	getTranslations () {
		return {
			en: "translations/en.json",
			de: "translations/de.json",
			fr: "translations/fr.json",
			es: "translations/es.json",
			it: "translations/it.json",
			nl: "translations/nl.json"
		};
	},

	start () {
		this.settings = null;
		this.persons = [];
		this.personBySlug = {};
		this.matcher = null;

		this.present = {}; // slug -> { name, lastSeen }
		this.presentKey = null;
		this.anyonePresent = null;
		this.hiddenByMe = new Set();

		this.lastMotion = 0;
		this.motionLevel = 0;
		this.motionFrames = 0;
		this.prevGray = null;
		this.lastUnknown = 0;
		this.lastRecognition = 0;
		this.recognizing = false;

		this.pendingAlert = null;
		this.lastAlert = 0;

		this.faceApiReady = false;
		this.loadedDetector = null;
		this.cameraOk = false;
		this.cameraSource = null; // "browser" or "rpicam"
		this.cameraRun = 0;
		this.frameId = 0;
		this.frameAt = 0;
		this.error = null;
		this.devices = [];
		this.greeting = null;
		this.domReady = false;

		this.sendSocketNotification("INIT", { config: this.config, language: config.language });
	},

	// ------------------------------------------------------------------ MM hooks

	notificationReceived (notification, payload) {
		if (notification === "DOM_OBJECTS_CREATED") {
			this.domReady = true;
			this.refreshVisibility();
		} else if (notification === "MOTIONDETECT_SET_HOLIDAY") {
			const enabled = typeof payload === "object" && payload !== null ? payload.enabled !== false : payload !== false;
			this.sendSocketNotification("SET_HOLIDAY", enabled);
		}
	},

	socketNotificationReceived (notification, payload) {
		switch (notification) {
			case "SETTINGS":
				this.applySettings(payload);
				break;
			case "CAPTURE_REQUEST":
				this.handleCapture(payload);
				break;
		}
	},

	getDom () {
		const wrapper = document.createElement("div");
		wrapper.className = "mmm-motiondetect";
		if (!this.settings) return wrapper;
		const d = this.settings.display;

		if (this.error && d.showStatus) {
			const el = document.createElement("div");
			el.className = "md-error small";
			el.textContent = `${this.translate("CAMERA_ERROR")}: ${this.error}`;
			wrapper.appendChild(el);
		}

		if (d.showGreeting && this.greeting) {
			const el = document.createElement("div");
			el.className = "md-greeting bright medium";
			el.textContent = this.translate("GREETING", { name: this.greeting.name });
			wrapper.appendChild(el);
		}

		if (d.showStatus && this.isHolidayActive()) {
			const el = document.createElement("div");
			el.className = "md-holiday small";
			el.innerHTML = "<i class=\"fa fa-shield-halved\"></i> ";
			el.appendChild(document.createTextNode(this.translate("HOLIDAY_ACTIVE")));
			wrapper.appendChild(el);
		}

		if (d.showPreview) {
			if (!this.previewCanvas) {
				this.previewCanvas = document.createElement("canvas");
				this.previewCanvas.className = "md-preview";
				this.previewCanvas.width = 240;
				this.previewCanvas.height = 180;
			}
			wrapper.appendChild(this.previewCanvas);
			const info = document.createElement("div");
			info.className = "md-preview-info xsmall dimmed";
			this.previewInfo = info;
			wrapper.appendChild(info);
		} else {
			this.previewInfo = null;
		}
		return wrapper;
	},

	// ------------------------------------------------------------------ settings

	applySettings ({ settings, persons }) {
		const previous = this.settings;
		this.settings = settings;
		this.persons = persons || [];
		this.personBySlug = {};
		this.persons.forEach((p) => {
			this.personBySlug[p.slug] = p;
		});

		if (!previous) {
			this.loadModels().then(() => this.buildMatcher());
			this.startCamera();
		} else {
			if (JSON.stringify(previous.camera) !== JSON.stringify(settings.camera)) this.startCamera();
			if (previous.recognition.detector !== settings.recognition.detector && this.faceApiReady) {
				this.loadDetector().catch((e) => Log.error(`[MMM-MotionDetect] ${e.message}`));
			}
			this.buildMatcher();
		}

		// forget persons that were deleted
		Object.keys(this.present).forEach((slug) => {
			if (!this.personBySlug[slug]) delete this.present[slug];
		});

		this.startLoop();
		this.refreshVisibility();
		this.updateDom();
	},

	// ------------------------------------------------------------------ face-api

	modelUri () {
		return this.file("node_modules/@vladmandic/face-api/model");
	},

	async loadModels () {
		if (typeof faceapi === "undefined") {
			Log.warn("[MMM-MotionDetect] face-api.js not loaded - face recognition disabled. Run 'npm install' in the module folder.");
			return;
		}
		try {
			try {
				await faceapi.tf.setBackend("webgl");
			} catch {
				Log.warn("[MMM-MotionDetect] WebGL not available, using default tfjs backend");
			}
			await faceapi.tf.ready();
			const uri = this.modelUri();
			await this.loadDetector();
			await faceapi.nets.faceLandmark68Net.loadFromUri(uri);
			await faceapi.nets.faceRecognitionNet.loadFromUri(uri);
			this.faceApiReady = true;
			Log.info(`[MMM-MotionDetect] face-api ready (backend: ${faceapi.tf.getBackend()})`);
		} catch (e) {
			this.faceApiReady = false;
			Log.error(`[MMM-MotionDetect] could not load face models: ${e.message}`);
		}
	},

	async loadDetector () {
		const detector = this.settings.recognition.detector === "ssd" ? "ssd" : "tiny";
		const net = detector === "ssd" ? faceapi.nets.ssdMobilenetv1 : faceapi.nets.tinyFaceDetector;
		if (!net.isLoaded) await net.loadFromUri(this.modelUri());
		this.loadedDetector = detector;
	},

	detectorOptions () {
		const r = this.settings.recognition;
		if (this.loadedDetector === "ssd") {
			return new faceapi.SsdMobilenetv1Options({ minConfidence: r.minConfidence });
		}
		const sizes = [128, 160, 224, 320, 416, 512, 608];
		const inputSize = sizes.includes(Number(r.inputSize)) ? Number(r.inputSize) : 320;
		return new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold: r.minConfidence });
	},

	buildMatcher () {
		this.matcher = null;
		if (typeof faceapi === "undefined") return;
		const labeled = this.persons
			.filter((p) => p.descriptors && p.descriptors.length)
			.map((p) => new faceapi.LabeledFaceDescriptors(p.slug, p.descriptors.map((d) => new Float32Array(d))));
		if (labeled.length) this.matcher = new faceapi.FaceMatcher(labeled, this.settings.recognition.matchThreshold);
	},

	// ------------------------------------------------------------------ camera

	async startCamera () {
		this.stopCamera();
		clearTimeout(this.cameraRetry);
		const run = ++this.cameraRun; // invalidates older, still running starts
		const c = this.settings.camera;
		try {
			const tryPi = c.source === "rpicam" || (c.source !== "browser" && !c.deviceId);
			if (tryPi && await this.startPiCamera(run, c.source === "rpicam")) {
				if (run !== this.cameraRun) return;
				this.cameraStarted("rpicam");
				this.pollPiCamera(run);
				return;
			}
			if (run !== this.cameraRun) return;
			if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
				throw new Error("getUserMedia is not supported by this browser");
			}
			const video = { width: { ideal: c.width }, height: { ideal: c.height } };
			if (c.deviceId) video.deviceId = { exact: c.deviceId };
			const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
			if (run !== this.cameraRun) {
				stream.getTracks().forEach((t) => t.stop());
				return;
			}
			this.stream = stream;

			if (!this.video) {
				this.video = document.createElement("video");
				this.video.muted = true;
				this.video.playsInline = true;
				this.video.setAttribute("autoplay", "");
				this.video.style.cssText = "position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0;pointer-events:none;";
				document.body.appendChild(this.video);
			}
			this.video.srcObject = this.stream;
			await this.video.play();
			if (run !== this.cameraRun) return;
			try {
				this.devices = (await navigator.mediaDevices.enumerateDevices())
					.filter((d) => d.kind === "videoinput")
					.map((d) => ({ deviceId: d.deviceId, label: d.label }));
			} catch {
				this.devices = [];
			}
			this.cameraStarted("browser");
		} catch (e) {
			if (run === this.cameraRun) this.cameraFailed(e);
		}
	},

	cameraStarted (source) {
		this.cameraSource = source;
		this.cameraOk = true;
		this.error = null;
		this.prevGray = null;
		Log.info(`[MMM-MotionDetect] camera started (${source})`);
		this.refreshVisibility();
		this.updateDom();
	},

	cameraFailed (e) {
		this.stopCamera();
		this.error = e.message || String(e);
		Log.error(`[MMM-MotionDetect] camera error: ${this.error}`);
		this.cameraRetry = setTimeout(() => this.startCamera(), 30000);
		this.refreshVisibility(); // camera problems -> show everything (fail open)
		this.updateDom();
	},

	// Raspberry Pi camera modules are invisible to browsers: the node_helper reads them
	// with rpicam-vid and the frames are fetched here.

	/** Loads the current frame into this.frameCanvas. */
	async fetchPiFrame () {
		const res = await fetch("motiondetect/camera.jpg", { cache: "no-store" });
		if (!res.ok) {
			const body = await res.json().catch(() => ({}));
			throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
		}
		const image = await createImageBitmap(await res.blob());
		if (!this.frameCanvas) this.frameCanvas = document.createElement("canvas");
		if (this.frameCanvas.width !== image.width || this.frameCanvas.height !== image.height) {
			this.frameCanvas.width = image.width;
			this.frameCanvas.height = image.height;
		}
		this.frameCanvas.getContext("2d").drawImage(image, 0, 0);
		image.close();
		this.frameId++;
		this.frameAt = Date.now();
	},

	/** Waits for the first frame. Returns false if there is no Pi camera and a webcam may be used instead. */
	async startPiCamera (run, required) {
		const deadline = Date.now() + 20000;
		while (run === this.cameraRun) {
			try {
				await this.fetchPiFrame();
				return true;
			} catch (e) {
				if (!required && (e.status === 404 || e.status === 403)) return false;
				if (e.status !== 503 || Date.now() > deadline) throw e;
			}
			await new Promise((r) => setTimeout(r, 300));
		}
		return false;
	},

	async pollPiCamera (run) {
		while (run === this.cameraRun) {
			await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(100, Number(this.settings.motion.interval) || 250))));
			if (run !== this.cameraRun) return;
			try {
				await this.fetchPiFrame();
			} catch (e) {
				if (run === this.cameraRun && Date.now() - this.frameAt > 5000) {
					this.cameraFailed(e);
					return;
				}
			}
		}
	},

	stopCamera () {
		this.cameraRun++;
		if (this.stream) {
			this.stream.getTracks().forEach((t) => t.stop());
			this.stream = null;
		}
		this.cameraOk = false;
	},

	videoReady () {
		if (!this.cameraOk) return false;
		if (this.cameraSource === "rpicam") return Date.now() - this.frameAt < 5000;
		return Boolean(this.video) && this.video.readyState >= 2 && this.video.videoWidth > 0;
	},

	/** Element with the current camera image */
	cameraImage () {
		return this.cameraSource === "rpicam" ? this.frameCanvas : this.video;
	},

	// ------------------------------------------------------------------ main loop

	startLoop () {
		clearInterval(this.loopTimer);
		clearInterval(this.statusTimer);
		this.loopTimer = setInterval(() => this.tick(), Math.max(100, Number(this.settings.motion.interval) || 250));
		this.statusTimer = setInterval(() => this.sendStatus(), 2000);
	},

	tick () {
		const now = Date.now();
		if (this.videoReady()) {
			if (this.settings.motion.enabled) this.detectMotion(now);
			this.maybeRecognize(now);
			if (this.settings.display.showPreview) this.drawPreview();
		}
		this.checkPresence(now);
		this.checkAlert(now);
	},

	detectMotion (now) {
		if (this.cameraSource === "rpicam") {
			if (this.frameId === this.motionFrameId) return; // no new image yet
			this.motionFrameId = this.frameId;
		}
		const W = 160, H = 120, N = W * H;
		if (!this.motionCanvas) {
			this.motionCanvas = document.createElement("canvas");
			this.motionCanvas.width = W;
			this.motionCanvas.height = H;
			this.motionCtx = this.motionCanvas.getContext("2d", { willReadFrequently: true });
		}
		this.motionCtx.drawImage(this.cameraImage(), 0, 0, W, H);
		const data = this.motionCtx.getImageData(0, 0, W, H).data;
		const gray = new Uint8Array(N);
		for (let i = 0, j = 0; i < N; i++, j += 4) {
			gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
		}
		if (this.prevGray) {
			const m = this.settings.motion;
			const threshold = m.pixelThreshold;
			let changed = 0;
			for (let i = 0; i < N; i++) {
				if (Math.abs(gray[i] - this.prevGray[i]) > threshold) changed++;
			}
			this.motionLevel = (changed / N) * 100;
			if (this.motionLevel >= m.sensitivity) {
				this.motionFrames++;
				if (this.motionFrames >= Math.max(1, m.minFrames)) this.onMotion(now);
			} else {
				this.motionFrames = 0;
			}
		}
		this.prevGray = gray;
	},

	onMotion (now) {
		const idleBefore = now - this.lastMotion > 5000;
		this.lastMotion = now;
		if (idleBefore) this.sendNotification("MOTIONDETECT_MOTION", { level: this.motionLevel });

		const h = this.settings.holiday;
		if (h.alertOnMotion && this.isHolidayActive()) this.queueAlert("motion", now);
	},

	maybeRecognize (now) {
		const r = this.settings.recognition;
		if (!r.enabled || !this.faceApiReady || this.recognizing) return;
		if (now - this.lastRecognition < Math.max(200, r.interval)) return;
		const motionActive = !this.settings.motion.enabled || !r.onlyAfterMotion
			|| now - this.lastMotion < r.motionWindow * 1000
			|| Object.keys(this.present).length > 0
			|| (this.pendingAlert !== null);
		if (motionActive) this.recognize();
	},

	async recognize () {
		this.recognizing = true;
		this.lastRecognition = Date.now();
		try {
			const results = await faceapi
				.detectAllFaces(this.snapshot(), this.detectorOptions())
				.withFaceLandmarks()
				.withFaceDescriptors();
			const t = Date.now();
			for (const res of results) {
				const match = this.matcher ? this.matcher.findBestMatch(res.descriptor) : null;
				if (match && match.label !== "unknown" && this.personBySlug[match.label]) {
					this.markPresent(this.personBySlug[match.label], t);
				} else {
					this.lastUnknown = t;
					const h = this.settings.holiday;
					if (h.alertOnUnknownFace && this.isHolidayActive()) this.queueAlert("unknown_face", t);
				}
			}
		} catch (e) {
			Log.error(`[MMM-MotionDetect] recognition failed: ${e.message}`);
		} finally {
			this.recognizing = false;
		}
	},

	markPresent (person, t) {
		const isNew = !this.present[person.slug];
		this.present[person.slug] = { name: person.name, lastSeen: t };
		if (isNew) {
			this.sendNotification("MOTIONDETECT_PERSON_ARRIVED", { name: person.name, slug: person.slug });
			this.sendSocketNotification("EVENT", { type: "recognized", name: person.name });
			this.greeting = { name: person.name, until: t + this.settings.display.greetingDuration * 1000 };
			this.updateDom(300);
		}
	},

	checkPresence (now) {
		if (!this.settings) return;
		const timeout = this.settings.recognition.presenceTimeout * 1000;
		for (const [slug, p] of Object.entries(this.present)) {
			if (now - p.lastSeen > timeout) {
				delete this.present[slug];
				this.sendNotification("MOTIONDETECT_PERSON_LEFT", { name: p.name, slug });
				this.sendSocketNotification("EVENT", { type: "left", name: p.name });
			}
		}
		const names = Object.keys(this.present).sort();
		const unknownPresent = this.settings.display.showForUnknownFaces && now - this.lastUnknown < timeout;
		const key = `${names.join(",")}|${unknownPresent}|${this.cameraOk}`;
		if (key !== this.presentKey) {
			this.presentKey = key;
			const anyone = names.length > 0 || unknownPresent;
			if (anyone !== this.anyonePresent) {
				this.anyonePresent = anyone;
				this.sendNotification("USER_PRESENCE", anyone);
			}
			this.applyVisibility(names, anyone);
		}
		if (this.greeting && now > this.greeting.until) {
			this.greeting = null;
			this.updateDom(300);
		}
	},

	refreshVisibility () {
		this.presentKey = null;
		this.checkPresence(Date.now());
	},

	/** Decides for each module whether it should be visible. */
	moduleShouldBeVisible (m, names, anyone) {
		const d = this.settings.display;
		if (!d.hideModulesWhenNobody) return true;
		if (!this.cameraOk) return true; // fail open: never lock the user out of the mirror
		const always = (d.alwaysVisible || []).map((s) => String(s).toLowerCase());
		const classes = String(m.data.classes || "").toLowerCase().split(/\s+/).filter(Boolean);
		if (always.includes(m.name.toLowerCase()) || classes.includes("md-always")) return true;
		const personClasses = classes
			.filter((c) => c.startsWith("md-") && this.personBySlug[c.slice(3)])
			.map((c) => c.slice(3));
		if (personClasses.length) return personClasses.some((s) => names.includes(s));
		return anyone;
	},

	applyVisibility (names, anyone) {
		if (!this.domReady || !this.settings) return;
		const speed = this.settings.display.animationSpeed;
		const lock = { lockString: this.identifier };
		MM.getModules().enumerate((m) => {
			if (m === this || m.identifier === this.identifier) return;
			const visible = this.moduleShouldBeVisible(m, names, anyone);
			if (visible && this.hiddenByMe.has(m.identifier)) {
				this.hiddenByMe.delete(m.identifier);
				m.show(speed, () => {}, lock);
			} else if (!visible && !this.hiddenByMe.has(m.identifier)) {
				this.hiddenByMe.add(m.identifier);
				m.hide(speed, () => {}, lock);
			}
		});
	},

	// ------------------------------------------------------------------ holiday alerts

	isHolidayActive () {
		const h = this.settings && this.settings.holiday;
		if (!h) return false;
		if (h.enabled) return true;
		const d = new Date();
		const pad = (n) => String(n).padStart(2, "0");
		const t = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
		return (h.schedule || []).some((r) => r && r.from <= t && t <= r.to);
	},

	queueAlert (type, now) {
		const h = this.settings.holiday;
		if (now - this.lastAlert < h.cooldownMinutes * 60000) return;
		if (this.pendingAlert) {
			if (type === "unknown_face") this.pendingAlert.type = type; // more specific reason
			return;
		}
		this.pendingAlert = { type, at: now + Math.max(0, h.alertDelay) * 1000, level: this.motionLevel };
	},

	checkAlert (now) {
		const p = this.pendingAlert;
		if (!p || now < p.at) return;
		this.pendingAlert = null;
		const h = this.settings.holiday;
		if (!this.isHolidayActive()) return;
		if (h.ignoreWhenRecognized && Object.keys(this.present).length) {
			this.sendSocketNotification("EVENT", {
				type: "alert_suppressed",
				name: Object.values(this.present).map((x) => x.name).join(", ")
			});
			this.lastAlert = now;
			return;
		}
		this.lastAlert = now;
		const image = h.attachSnapshot && this.videoReady() ? this.snapshot().toDataURL("image/jpeg", 0.85) : null;
		this.sendSocketNotification("ALERT", { type: p.type, level: Math.round(p.level * 100) / 100, image, time: now });
		this.sendNotification("MOTIONDETECT_ALERT", { type: p.type });
	},

	// ------------------------------------------------------------------ snapshots / web GUI capture

	snapshot () {
		const canvas = document.createElement("canvas");
		const image = this.cameraImage();
		canvas.width = image.videoWidth || image.width;
		canvas.height = image.videoHeight || image.height;
		canvas.getContext("2d").drawImage(image, 0, 0);
		return canvas;
	},

	cropFace (canvas, box) {
		const size = Math.max(box.width, box.height) * 1.4;
		const cx = box.x + box.width / 2;
		const cy = box.y + box.height / 2;
		const out = document.createElement("canvas");
		out.width = 160;
		out.height = 160;
		out.getContext("2d").drawImage(canvas, cx - size / 2, cy - size / 2, size, size, 0, 0, 160, 160);
		return out.toDataURL("image/jpeg", 0.9);
	},

	async handleCapture ({ requestId }) {
		const reply = (data) => this.sendSocketNotification("CAPTURE_RESULT", { requestId, ...data });
		if (!this.videoReady()) {
			reply({ error: this.error || "camera not ready" });
			return;
		}
		try {
			const canvas = this.snapshot();
			let faces = [];
			if (this.faceApiReady) {
				const results = await faceapi.detectAllFaces(canvas, this.detectorOptions()).withFaceLandmarks().withFaceDescriptors();
				faces = results.map((r) => {
					const b = r.detection.box;
					const match = this.matcher ? this.matcher.findBestMatch(r.descriptor) : null;
					const person = match && match.label !== "unknown" ? this.personBySlug[match.label] : null;
					return {
						box: { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) },
						score: Math.round(r.detection.score * 100) / 100,
						descriptor: Array.from(r.descriptor),
						thumbnail: this.cropFace(canvas, b),
						name: person ? person.name : null,
						distance: match ? Math.round(match.distance * 100) / 100 : null
					};
				}).sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height);
			}
			reply({ image: canvas.toDataURL("image/jpeg", 0.8), width: canvas.width, height: canvas.height, faces, faceApiReady: this.faceApiReady });
		} catch (e) {
			reply({ error: e.message });
		}
	},

	drawPreview () {
		if (!this.previewCanvas || !this.previewCanvas.isConnected) return;
		const ctx = this.previewCanvas.getContext("2d");
		ctx.drawImage(this.cameraImage(), 0, 0, this.previewCanvas.width, this.previewCanvas.height);
		if (this.previewInfo) {
			const names = Object.values(this.present).map((p) => p.name).join(", ") || "-";
			this.previewInfo.textContent = `motion ${this.motionLevel.toFixed(1)}% · ${names}`;
		}
	},

	sendStatus () {
		if (!this.settings) return;
		this.sendSocketNotification("STATUS", {
			cameraOk: this.cameraOk,
			cameraSource: this.cameraOk ? this.cameraSource : null,
			error: this.error,
			faceApiReady: this.faceApiReady,
			faceApiLoaded: typeof faceapi !== "undefined",
			motionLevel: Math.round(this.motionLevel * 100) / 100,
			lastMotion: this.lastMotion,
			present: Object.values(this.present),
			lastUnknown: this.lastUnknown,
			holidayActive: this.isHolidayActive(),
			devices: this.devices,
			modules: this.domReady
				? MM.getModules().filter((m) => m.identifier !== this.identifier).map((m) => ({
					name: m.name,
					identifier: m.identifier,
					position: m.data.position || "",
					classes: m.data.classes || "",
					hidden: this.hiddenByMe.has(m.identifier)
				}))
				: []
		});
	}
});
