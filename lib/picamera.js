/*
 * Raspberry Pi camera (libcamera) access through rpicam-vid.
 *
 * Browsers only see V4L2 webcams, not the CSI cameras of current Raspberry Pi OS versions.
 * rpicam-vid therefore writes an MJPEG stream to stdout, and the latest frame is kept in memory.
 * The process is started on the first request and stopped when nobody asks for frames any more.
 */
const childProcess = require("child_process");

const TOOLS = [
	{ list: "rpicam-hello", video: "rpicam-vid" },
	{ list: "libcamera-hello", video: "libcamera-vid" } // older Raspberry Pi OS
];
const FRAME_MAX_AGE = 3000;
const START_TIMEOUT = 15000;
const RESTART_DELAY = 5000;
const IDLE_TIMEOUT = 30000;
const FRAMERATE = 10;
const MAX_BUFFER = 20 * 1024 * 1024;
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** Sensor modes of the first camera in the output of "rpicam-hello --list-cameras", null = no camera. */
function parseCameraList (output) {
	const lines = String(output).split(/\r?\n/);
	const start = lines.findIndex((l) => (/^\s*0\s*:\s*\S/).test(l));
	if (start < 0) return null;
	const modes = [];
	let bits = 10;
	for (let i = start + 1; i < lines.length; i++) {
		if ((/^\s*\d+\s*:\s*\S/).test(lines[i])) break; // next camera
		const format = (/'[A-Z]+(\d+)\w*'\s*:/).exec(lines[i]);
		if (format) bits = Number(format[1]);
		const m = (/(\d+)x(\d+)\s*\[([\d.]+) fps - \(\d+, \d+\)\/(\d+)x(\d+) crop\]/).exec(lines[i]);
		if (m) modes.push({ width: +m[1], height: +m[2], fps: +m[3], cropArea: m[4] * m[5], bits });
	}
	return { name: lines[start].trim().split(/\s+/)[2] || "camera", modes };
}

/**
 * Smallest mode with the full field of view. Without this rpicam-vid may choose a mode that
 * only uses the centre of the sensor (e.g. 640x480 on the imx219).
 */
function chooseMode (modes, width, height) {
	const usable = modes.filter((m) => m.fps >= FRAMERATE);
	if (!usable.length) return null;
	const area = Math.max(...usable.map((m) => m.cropArea));
	const full = usable.filter((m) => m.cropArea === area)
		.sort((a, b) => a.width * a.height - b.width * b.height || b.bits - a.bits);
	return full.find((m) => m.width >= width && m.height >= height) || full[full.length - 1];
}

class PiCamera {
	constructor ({ spawn = childProcess.spawn, execFile = childProcess.execFile, log = console } = {}) {
		this.spawn = spawn;
		this.execFile = execFile;
		this.log = log;
		this.detected = null;
		this.process = null;
		this.frame = null;
		this.frameAt = 0;
		this.error = null;
		this.failedAt = 0;
	}

	/** Resolves to { command, modes, name } or null if there is no Raspberry Pi camera. */
	detect () {
		if (!this.detecting) {
			this.detecting = this.runDetection().finally(() => {
				this.detecting = null;
			});
		}
		return this.detected ? Promise.resolve(this.detected) : this.detecting;
	}

	async runDetection () {
		if (this.detected) return this.detected;
		for (const tool of TOOLS) {
			const output = await new Promise((resolve) => {
				this.execFile(tool.list, ["--list-cameras"], { timeout: 10000 }, (err, stdout, stderr) => resolve(`${stdout || ""}\n${stderr || ""}`));
			});
			const camera = parseCameraList(output);
			if (camera) {
				this.detected = { command: tool.video, ...camera };
				this.log.log(`[MMM-MotionDetect] Raspberry Pi camera found: ${camera.name}`);
				return this.detected;
			}
		}
		return null;
	}

	/**
	 * Returns { frame } (JPEG buffer), { starting: true }, { missing: true } or { error }.
	 */
	async getFrame ({ width, height }) {
		const camera = await this.detect();
		if (!camera) return { missing: true };

		const key = `${width}x${height}`;
		if (this.process && this.key !== key) this.stop();
		clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => this.stop(), IDLE_TIMEOUT);
		if (this.idleTimer.unref) this.idleTimer.unref();

		const now = Date.now();
		if (this.process && now - Math.max(this.frameAt, this.startedAt) > START_TIMEOUT) {
			this.stop();
			this.fail("camera delivers no images");
		}
		if (!this.process) {
			if (this.error && now - this.failedAt < RESTART_DELAY) return { error: this.error };
			this.start(camera, width, height, key);
		}
		return this.frame && now - this.frameAt < FRAME_MAX_AGE ? { frame: this.frame } : { starting: true };
	}

	start (camera, width, height, key) {
		const mode = chooseMode(camera.modes, width, height);
		const args = [
			"--nopreview", "--timeout", "0", "--codec", "mjpeg", "--quality", "80", "--flush",
			"--width", String(width), "--height", String(height), "--framerate", String(FRAMERATE)
		];
		if (mode) args.push("--mode", `${mode.width}:${mode.height}:${mode.bits}:P`);
		args.push("--output", "-");

		const proc = this.spawn(camera.command, args, { stdio: ["ignore", "pipe", "pipe"] });
		this.process = proc;
		this.key = key;
		this.startedAt = Date.now();
		this.frame = null;
		this.frameAt = 0;
		this.error = null;

		let buffer = Buffer.alloc(0);
		let stderr = "";
		proc.stdout.on("data", (chunk) => {
			if (this.process !== proc) return;
			buffer = this.extractFrames(Buffer.concat([buffer, chunk]));
		});
		proc.stderr.on("data", (d) => {
			stderr = (stderr + d).slice(-4000);
		});
		const ended = (message) => {
			if (this.process !== proc) return; // stopped by us
			this.process = null;
			this.fail(message);
		};
		proc.on("error", (e) => ended(e.message));
		proc.on("close", (code) => {
			const line = stderr.split(/\r?\n/).filter((l) => (/error|failed|busy/i).test(l)).pop();
			ended(line ? line.replace(/^ERROR:\s*|\*{3}/g, "").trim() : `${camera.command} exited with code ${code}`);
		});
	}

	/** Keeps the last complete JPEG of the buffer and returns the unfinished rest. */
	extractFrames (buffer) {
		for (;;) {
			const start = buffer.indexOf(SOI);
			if (start < 0) return buffer.subarray(-1); // the marker may be split between two chunks
			const end = buffer.indexOf(EOI, start + 2);
			if (end < 0) return buffer.length > MAX_BUFFER ? Buffer.alloc(0) : buffer.subarray(start);
			this.frame = Buffer.from(buffer.subarray(start, end + 2));
			this.frameAt = Date.now();
			buffer = buffer.subarray(end + 2);
		}
	}

	fail (message) {
		this.error = message;
		this.failedAt = Date.now();
		this.frame = null;
		this.log.error(`[MMM-MotionDetect] Raspberry Pi camera: ${message}`);
	}

	stop () {
		clearTimeout(this.idleTimer);
		const proc = this.process;
		this.process = null;
		this.frame = null;
		if (proc) proc.kill();
	}
}

module.exports = { PiCamera, parseCameraList, chooseMode };
