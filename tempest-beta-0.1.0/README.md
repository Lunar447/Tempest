# Tempest (Beta)

A weather map with radar, U.S. alerts and forecast layers.

**Beta. Don't rely on it for life-safety decisions. Follow official warnings.**

## Run it
1. Install Node.js 18 or newer (the current LTS is best).
2. In this folder, run `npm start`. There is nothing to install.
3. Open http://localhost:4173

An internet connection is required.

## Options (environment variables)
- `PORT`: default 4173
- `HOST`: default 127.0.0.1 (this computer only). `0.0.0.0` shares it on your network.
  Location features on other devices need HTTPS.
- `TRIPCHECK_KEY`: your own ODOT TripCheck key, needed only for Oregon road cameras.

## Known limits
- Alerts without a boundary in the NWS feed appear in the list but not on the map.
- Point forecasts and alerts cover the U.S. only.

## Data sources
NOAA/NWS, RainViewer, OpenStreetMap, Esri, Open-Meteo (CC BY 4.0), MassOutage (massoutage.com), ODOT TripCheck.
