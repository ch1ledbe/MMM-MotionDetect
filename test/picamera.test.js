const { test } = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { PiCamera, parseCameraList, chooseMode } = require("../lib/picamera");

// real output of "rpicam-hello --list-cameras" on a Raspberry Pi 5
const LIST = `Available cameras
-----------------
0 : imx219 [3280x2464 10-bit RGGB] (/base/axi/pcie@1000120000/rp1/i2c@88000/imx219@10)
    Modes: 'SRGGB10_CSI2P' : 640x480 [206.65 fps - (1000, 752)/1280x960 crop]
                             1640x1232 [41.85 fps - (0, 0)/3280x2464 crop]
                             1920x1080 [47.57 fps - (680, 692)/1920x1080 crop]
                             3280x2464 [21.19 fps - (0, 0)/3280x2464 crop]
           'SRGGB8' : 640x480 [206.65 fps - (1000, 752)/1280x960 crop]
                      1640x1232 [83.70 fps - (0, 0)/3280x2464 crop]
                      1920x1080 [47.57 fps - (680, 692)/1920x1080 crop]
                      3280x2464 [21.19 fps - (0, 0)/3280x2464 crop]
`;
const log = { log () {}, error () {} };
const jpeg = (n) => Buffer.from([0xff, 0xd8, n, n, 0xff, 0xd9]);

function setup (output = LIST) {
	const procs = [];
	const camera = new PiCamera({
		log,
		execFile: (cmd, args, opts, cb) => setImmediate(() => cb(null, output, "")),
		spawn: (command, args) => {
			const p = Object.assign(new EventEmitter(), { command, args, stdout: new EventEmitter(), stderr: new EventEmitter(), kill () { p.killed = true; } });
			procs.push(p);
			return p;
		}
	});
	return { camera, procs };
}
const size = { width: 640, height: 480 };

test("camera list is parsed and a mode with full field of view is chosen", () => {
	const c = parseCameraList(LIST);
	assert.strictEqual(c.name, "imx219");
	assert.strictEqual(c.modes.length, 8);
	const m = chooseMode(c.modes, 640, 480);
	assert.deepStrictEqual([m.width, m.height, m.bits], [1640, 1232, 10]);
	assert.strictEqual(chooseMode(c.modes, 1920, 1080).width, 3280);
	assert.strictEqual(chooseMode([], 640, 480), null);
	assert.strictEqual(parseCameraList("No cameras available!"), null);
});

test("frames split over several chunks are reassembled, the latest is returned", async () => {
	const { camera, procs } = setup();
	assert.deepStrictEqual(await camera.getFrame(size), { starting: true });
	assert.strictEqual(procs[0].command, "rpicam-vid");
	assert.ok(procs[0].args.join(" ").includes("--mode 1640:1232:10:P"));
	const data = Buffer.concat([jpeg(1), jpeg(2), jpeg(3).subarray(0, 5)]);
	for (const byte of data) procs[0].stdout.emit("data", Buffer.from([byte]));
	assert.deepStrictEqual((await camera.getFrame(size)).frame, jpeg(2));
	procs[0].stdout.emit("data", Buffer.from([0xd9]));
	assert.deepStrictEqual((await camera.getFrame(size)).frame, jpeg(3));
	assert.strictEqual(procs.length, 1);
	// other size -> restart
	await camera.getFrame({ width: 1280, height: 720 });
	assert.ok(procs[0].killed);
	assert.strictEqual(procs.length, 2);
	camera.stop();
	assert.ok(procs[1].killed);
});

test("errors of rpicam-vid are reported, then it is restarted", async () => {
	const { camera, procs } = setup();
	await camera.getFrame(size);
	procs[0].stderr.emit("data", "ERROR: *** failed to acquire camera ***\n");
	procs[0].emit("close", 255);
	assert.deepStrictEqual(await camera.getFrame(size), { error: "failed to acquire camera" });
	camera.failedAt = 0;
	assert.deepStrictEqual(await camera.getFrame(size), { starting: true });
	assert.strictEqual(procs.length, 2);
	camera.stop();
});

test("no camera", async () => {
	const { camera, procs } = setup("No cameras available!");
	assert.deepStrictEqual(await camera.getFrame(size), { missing: true });
	assert.strictEqual(procs.length, 0);
});
