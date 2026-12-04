# Bau Lüftomator – Web

Lüftungs-Ampel für die Rohbau-Trocknung in 46354 Südlohn: **https://s1mon91k.github.io/bau-lueftomator/**

- Außenwerte live im Browser: DWD (Bright Sky), openSenseMap, Sensor.Community – nur gemessene Werte
- Bau-Innenwerte aus Apple Home, hochgeladen von der Bau-Lüftomator-Mac-App in einen GitHub-Gist
- Ampel (Grün = Fenster zu, Gelb = lohnt sich, Rot = dringend lüften), Lüftungsplaner 48 h (Open-Meteo-Prognose), Lüftungs-Log mit Wasser-Schätzung, Verlauf
- Kiosk-tauglich: alle Daten alle 2 min neu, Code-Updates werden automatisch erkannt und geladen, Display bleibt wach (Wake Lock)

Statische Seite ohne Build-Schritt (`index.html`, `style.css`, `app.js`).
