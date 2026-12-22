# MMM-MotionDetect

A [MagicMirror²](https://magicmirror.builders) module that

- **recognizes people** with a camera (face recognition with [face-api.js](https://github.com/vladmandic/face-api), runs locally – no cloud)
- **shows the other modules only while a known person stands in front of the mirror** – optionally per person
- **detects motion** and, while **holiday mode** is active, **sends alert e-mails** with a camera snapshot
- is translated into **English, German, French, Spanish, Italian and Dutch** (uses the mirror's `language` setting, like other modules)
- comes with a **web GUI** (`http://<mirror-ip>:8080/motiondetect`) for all settings, enrolling persons, live view, events and alert pictures

<img src="screenshots/status.png" alt="Web GUI, Status tab: camera state, live view with a recognized and an unknown face, events and alert snapshots" width="700">

*The web GUI with demo data. More screenshots are in the sections below.*

## Installation

```bash
cd ~/MagicMirror/modules
git clone <this repository> MMM-MotionDetect   # or copy the folder
cd MMM-MotionDetect
npm install
```

Add the module to `config/config.js`:

```js
{
	module: "MMM-MotionDetect",
	position: "top_center",          // greeting / holiday status; omit position to run invisibly
	config: {
		display: {
			alwaysVisible: ["clock"]    // modules that are never hidden
		},
		admin: {
			password: "change-me"       // protects the web GUI – strongly recommended
		}
	}
},
```

Everything else can be set in the web GUI. Values from the GUI override `config.js`; **Reset to config.js** in the GUI discards them again.

### Camera access

Face and motion detection run in the mirror's browser/Electron. The camera type is set with `camera.source` (GUI: *Detection → Camera type*):

- **USB webcams** (`"browser"`) are opened by the browser itself.
- **Raspberry Pi camera modules** (`"rpicam"`) are invisible to browsers. The module reads them with `rpicam-vid` (or `libcamera-vid`), which Raspberry Pi OS includes. If `rpicam-hello --list-cameras` shows the camera, no `libcamerify` or loopback device is needed. The mirror must be displayed on the Pi itself, and no other program may use the camera at the same time.
- `"auto"` (default) uses a Raspberry Pi camera module if there is one, otherwise a webcam. Selecting a specific webcam also makes `"auto"` use that webcam.
- For webcams, browsers only allow camera access on `localhost` or `https`. When the mirror is shown on another device (server mode), that device's camera is used and the page must be opened via `https` or `localhost`.
- Only one browser window should run the mirror at a time, otherwise every window opens the camera.

Recognition with the **Tiny** detector runs fine on a Raspberry Pi 4/5. For a Pi 3 increase the recognition interval and keep *Only recognize after motion* on.

## Web GUI

Open `http://<mirror-ip>:8080/motiondetect` (port = MagicMirror `port`). Your browser must be allowed by MagicMirror's `ipWhitelist` (e.g. `ipWhitelist: []` for the whole LAN, or add your subnet), and the mirror must be configured with `address: "0.0.0.0"` to be reachable from other devices.

| Tab | |
|---|---|
| **Status** | Camera / recognition state, live motion level, who is recognized, start/stop holiday mode, live camera view with recognized faces, event log, alert pictures |
| **Persons** | Add persons, upload photos (faces are detected in your browser) or capture faces with the mirror camera |
| **Detection** | Motion sensitivity, face recognition parameters, camera selection |
| **Display** | Hide modules while nobody is recognized, always visible modules, greeting – plus a table showing which module is visible for whom |
| **Holiday** | Holiday mode on/off, scheduled holiday periods, alert rules |
| **E-mail** | SMTP settings, recipients, e-mail language, test e-mail |
| **Security** | Password and access token for the web GUI |

**Persons** – add people and their face samples:

<img src="screenshots/persons.png" alt="Persons tab with two persons and their face samples" width="700">

<details>
<summary>More screenshots: Detection and E-mail</summary>

**Detection**

<img src="screenshots/detection.png" alt="Detection tab: motion detection, face recognition and camera settings" width="700">

**E-mail**

<img src="screenshots/email.png" alt="E-mail tab: SMTP settings and test e-mail button" width="700">

</details>

### Access token

Instead of (or in addition to) the password you can use an **access token** – handy as a bookmark on your phone or for scripts and home automation.

1. Open **Security → Access token → Generate token**.
2. Copy the **access link** (`http://<mirror>:8080/motiondetect?token=…`) and open it once on each device. The browser keeps the token in a cookie and the token is removed from the address bar.
3. Scripts send the token as header:

   ```bash
   curl -H "Authorization: Bearer <token>" http://<mirror>:8080/motiondetect/api/status
   ```

   (`X-MotionDetect-Token: <token>` works as well.)

<img src="screenshots/security.png" alt="Security tab: password and a newly generated access token" width="700">

The token is shown only once – the mirror stores just its SHA-256 hash. *Generate new token* invalidates the old one, *Revoke token* removes it. You can also set a token in `config.js` (`admin: { token: "..." }`); a token generated in the GUI takes precedence.

Without a valid token or password the GUI shows a login page asking for the token (and the browser's password prompt if a password is set). After 10 failed attempts a client is blocked for 10 minutes.

Use `https` (e.g. a reverse proxy) if you access the mirror from outside your home network – over plain `http` the token and password are sent unencrypted.

## Showing modules to specific persons

When *Show modules only to recognized persons* is on, all other modules are hidden while nobody is recognized. Control visibility per module with CSS classes in `config.js`:

| `classes` of a module | visible when |
|---|---|
| *(none)* | any known person is recognized |
| `md-always` | always (same as listing it in `alwaysVisible`) |
| `md-anna` | Anna is recognized |
| `md-anna md-tom` | Anna **or** Tom is recognized |

The class name is `md-` + the person's name in lower case with spaces/special characters replaced by `-` (the GUI shows the exact class for every person).

```js
{ module: "calendar", position: "top_left", classes: "md-anna", config: { /* Anna's calendar */ } },
```

The **Display** tab shows which module is visible for whom:

<img src="screenshots/display.png" alt="Display tab: visibility settings and table of modules with the persons who can see them" width="700">

If the camera fails, all modules are shown so the mirror never stays empty.

## Holiday mode

Holiday mode is active when it is switched on (GUI, `config.js`, or notification) **or** today is inside one of the scheduled periods. While active:

- motion (and/or an unknown face) starts an alert,
- after `alertDelay` seconds the module checks whether a known person was recognized (e.g. a neighbour you enrolled) – then no alert is sent,
- otherwise a snapshot is saved (last 50 are kept, visible in the GUI) and an e-mail is sent,
- at most one alert every `cooldownMinutes`.

<img src="screenshots/holiday.png" alt="Holiday tab: holiday mode switch, scheduled periods and alert rules" width="700">

## Configuration reference

All options with their defaults (see [`lib/defaults.js`](lib/defaults.js)):

```js
config: {
	language: "",                  // e-mail language, "" = mirror language
	camera: {
		source: "auto",              // "auto" | "rpicam" (Raspberry Pi camera module) | "browser" (USB webcam)
		deviceId: "",                // webcam to use, "" = default
		width: 640,
		height: 480
	},
	motion: {
		enabled: true,
		interval: 250,               // ms between motion checks
		pixelThreshold: 30,          // 0-255 brightness change per pixel
		sensitivity: 1.5,            // % changed pixels = motion
		minFrames: 2
	},
	recognition: {
		enabled: true,
		detector: "tiny",            // "tiny" | "ssd"
		inputSize: 320,
		minConfidence: 0.5,
		matchThreshold: 0.5,         // lower = stricter
		interval: 1500,              // ms
		onlyAfterMotion: true,
		motionWindow: 10,            // s
		presenceTimeout: 60          // s
	},
	display: {
		hideModulesWhenNobody: true,
		showForUnknownFaces: false,
		alwaysVisible: [],
		animationSpeed: 1000,
		showGreeting: true,
		greetingDuration: 10,
		showStatus: true,
		showPreview: false
	},
	holiday: {
		enabled: false,
		schedule: [],                // [{ from: "2026-12-20", to: "2027-01-06" }]
		alertOnMotion: true,
		alertOnUnknownFace: true,
		ignoreWhenRecognized: true,
		alertDelay: 3,
		cooldownMinutes: 10,
		attachSnapshot: true
	},
	email: {
		enabled: false,
		host: "", port: 587, secure: false,
		user: "", pass: "",
		from: "", to: "",            // to: comma separated
		subjectPrefix: "[MagicMirror]"
	},
	admin: {
		password: "",                // web GUI password (HTTP Basic auth, any user name)
		token: ""                    // web GUI / API access token, better generated in the GUI
	}
}
```

## Notifications

| Sent | Payload |
|---|---|
| `USER_PRESENCE` | `true` / `false` – compatible with screen-off modules (e.g. MMM-ScreenControl style modules) |
| `MOTIONDETECT_PERSON_ARRIVED` / `MOTIONDETECT_PERSON_LEFT` | `{ name, slug }` |
| `MOTIONDETECT_MOTION` | `{ level }` (at most every 5 s) |
| `MOTIONDETECT_ALERT` | `{ type: "motion" \| "unknown_face" }` |

| Received | Payload |
|---|---|
| `MOTIONDETECT_SET_HOLIDAY` | `true`/`false` or `{ enabled: true/false }` – e.g. from a remote control or voice module |

## Data & privacy

Persons, face crops and descriptors, alert pictures, the event log and GUI settings are stored in `~/.mmm-motiondetect` (set `MMM_MOTIONDETECT_DATA` to change it) – outside the module folder, because MagicMirror publishes module folders on the web server. Photos uploaded in the GUI are analysed in your browser; only a 160×160 face crop and the 128-number descriptor are sent to the mirror. Nothing leaves your network except the alert e-mails.

Set a GUI password or access token: the GUI shows live camera images.

## License

MIT
