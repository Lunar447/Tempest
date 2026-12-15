# Tempest (Beta)

A weather map with radar, U.S. alerts and forecast layers.

**Beta. Don't rely on it for life-safety decisions. Follow official warnings.**

Pick your system: [Windows](#windows) · [Mac](#mac) · [Linux](#linux)

You need an internet connection.

## Windows

**1. Install Node.js**

Download the **LTS** installer from https://nodejs.org and run it.

**2. Download Tempest**

Download the zip from the **Releases** page and unzip it.

**3. Open a terminal in the Tempest folder** (the one with `server.js`)

Open the folder, click the address bar, type `cmd` and press Enter.

**4. Start Tempest**

```
node server.js
```

**5. Open it**

When you see `Tempest beta ready`, go to http://localhost:4173 in your browser.
Keep the terminal open. Press Ctrl+C to stop.

## Mac

**1. Install Node.js**

Download the **LTS** installer from https://nodejs.org and run it.

**2. Download Tempest**

Download the zip from the **Releases** page and unzip it.

**3. Open a terminal in the Tempest folder** (the one with `server.js`)

Open **Terminal**, type `cd ` (with a space), drag the Tempest folder onto the window and press Enter.

**4. Start Tempest**

```
node server.js
```

**5. Open it**

When you see `Tempest beta ready`, go to http://localhost:4173 in your browser.
Keep the terminal open. Press Ctrl+C to stop.

## Linux

**1. Install Node.js**

Run the command for your system.

Ubuntu, Debian, Mint or Pop!_OS:

```
sudo apt update && sudo apt install nodejs
```

Fedora:

```
sudo dnf install nodejs
```

Arch or Manjaro:

```
sudo pacman -S nodejs
```

Then run `node -v`. If the number is below 18, get the LTS version from https://nodejs.org

**2. Download Tempest**

Download the zip from the **Releases** page and unzip it.

**3. Open a terminal in the Tempest folder** (the one with `server.js`)

Right-click in the folder and choose **Open in Terminal**, or use `cd` to go to it.

**4. Start Tempest**

```
node server.js
```

**5. Open it**

When you see `Tempest beta ready`, go to http://localhost:4173 in your browser.
Keep the terminal open. Press Ctrl+C to stop.

## Phones and tablets
Tempest can't run on a phone or tablet, but one on the same Wi-Fi can view it.
Start it with `HOST=0.0.0.0` (see Options), then open `http://COMPUTER-IP:4173`,
using your computer's local IP address. Your firewall may ask you to allow it.
Anyone on that network can then open it. Location features won't work this way,
because they need HTTPS.

## Options

| Setting | What it does |
|---|---|
| `PORT` | Port number (default 4173) |
| `HOST` | `127.0.0.1` (default, this computer only) or `0.0.0.0` (your network) |
| `TRIPCHECK_KEY` | Your own ODOT TripCheck key, for Oregon road cameras |

Example, changing the port:

- **Mac and Linux:** `PORT=4174 node server.js`
- **Windows Command Prompt:** `set "PORT=4174"` then `node server.js`
- **Windows PowerShell:** `$env:PORT=4174` then `node server.js`

## Troubleshooting
- **`node` not found:** Node.js isn't installed, or the terminal was opened before you installed it. Open a new one. On some Linux systems the command is `nodejs`.
- **`Cannot find module ... server.js`:** you're in the wrong folder.
- **`EADDRINUSE`:** the port is in use. Change `PORT`.

## Known limits
- Alerts without a boundary in the NWS feed appear in the list but not on the map.
- Point forecasts and alerts cover the U.S. only.

## Report a problem
Open an issue on the **Issues** tab. Say what you did, what happened, and your system and browser.

## Data sources
NOAA/NWS, RainViewer, OpenStreetMap, Esri, Open-Meteo (CC BY 4.0), MassOutage (massoutage.com), ODOT TripCheck.
