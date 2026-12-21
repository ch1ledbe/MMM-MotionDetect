/**
 * Default settings of MMM-MotionDetect.
 *
 * Effective settings = these defaults
 *                    <- values from config/config.js (module "config" block)
 *                    <- values changed in the web GUI (stored in <dataDir>/settings.json)
 */
module.exports = {
	// Language used for e-mails. Empty = language of the mirror (config.language).
	language: "",

	camera: {
		// "auto"    = Raspberry Pi camera module if there is one, otherwise a webcam
		// "rpicam"  = Raspberry Pi camera module (read with rpicam-vid on the mirror)
		// "browser" = USB webcam, opened by the browser / Electron
		source: "auto",
		deviceId: "", // webcam to use, empty = default camera
		width: 640,
		height: 480
	},

	motion: {
		enabled: true,
		interval: 250, // ms between two motion checks
		pixelThreshold: 30, // brightness difference (0-255) for a pixel to count as "changed"
		sensitivity: 1.5, // % of changed pixels needed to count as motion
		minFrames: 2 // consecutive frames above sensitivity before motion is reported
	},

	recognition: {
		enabled: true,
		detector: "tiny", // "tiny" (fast, Raspberry Pi) or "ssd" (more accurate, slower)
		inputSize: 320, // tiny detector input size: 160, 224, 320, 416, 512, 608
		minConfidence: 0.5, // minimum face detection score
		matchThreshold: 0.5, // max. descriptor distance to accept a match (lower = stricter)
		interval: 1500, // ms between two recognition runs
		onlyAfterMotion: true, // only run recognition after motion (saves CPU)
		motionWindow: 10, // s after the last motion during which recognition keeps running
		presenceTimeout: 60 // s a recognized person counts as present after last being seen
	},

	display: {
		hideModulesWhenNobody: true, // hide all other modules while nobody is recognized
		showForUnknownFaces: false, // also show modules when an unknown face is seen
		alwaysVisible: [], // module names that are never hidden, e.g. ["clock"]
		animationSpeed: 1000,
		showGreeting: true,
		greetingDuration: 10, // s
		showStatus: true, // show holiday mode / camera errors in the module
		showPreview: false // show the camera image (for setup)
	},

	holiday: {
		enabled: false, // holiday (alarm) mode switched on manually
		schedule: [], // [{ from: "2026-12-20", to: "2027-01-06" }] - active automatically on these days
		alertOnMotion: true,
		alertOnUnknownFace: true,
		ignoreWhenRecognized: true, // no alert if a known person (e.g. neighbour) is recognized
		alertDelay: 3, // s to wait after motion so that recognition can identify known persons
		cooldownMinutes: 10, // minimum time between two alert e-mails
		attachSnapshot: true
	},

	email: {
		enabled: false,
		host: "",
		port: 587,
		secure: false, // true for port 465, false for STARTTLS (587)
		user: "",
		pass: "",
		from: "",
		to: "", // comma separated list
		subjectPrefix: "[MagicMirror]"
	},

	admin: {
		password: "", // protects the web GUI (/motiondetect). Strongly recommended.
		// Access token for the web GUI and the API. Best generated in the GUI (Security tab),
		// which stores only a hash. Use it as link (/motiondetect?token=...) or as
		// "Authorization: Bearer <token>" header for scripts / home automation.
		token: ""
	}
};
