const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

const WAZE_URL = 'https://www.waze.com/live-map/api/georss';

// Rough km-per-degree helpers (good enough for small bounding boxes)
function bboxFromCenter(lat, lng, radiusKm) {
  const latDelta = radiusKm / 111.0;
  const lngDelta = radiusKm / (111.0 * Math.cos((lat * Math.PI) / 180));
  return {
    top: lat + latDelta,
    bottom: lat - latDelta,
    left: lng - lngDelta,
    right: lng + lngDelta,
  };
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingFrom(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  const brng = (toDeg(Math.atan2(y, x)) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return { degrees: Math.round(brng), compass: dirs[Math.round(brng / 45) % 8] };
}

app.get('/alerts', async (req, res) => {
  try {
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    const radiusKm = parseFloat(req.query.radius_km) || 8;
    const region = req.query.region || 'na'; // na | row | il

    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return res.status(400).json({ error: 'lat and lng query params are required' });
    }

    const bbox = bboxFromCenter(lat, lng, radiusKm);
    const params = new URLSearchParams({
      top: bbox.top,
      bottom: bbox.bottom,
      left: bbox.left,
      right: bbox.right,
      env: region,
      types: 'alerts',
    });

    const wazeRes = await fetch(`${WAZE_URL}?${params.toString()}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://www.waze.com/live-map',
        Origin: 'https://www.waze.com',
      },
    });

    if (!wazeRes.ok) {
      return res.status(502).json({ error: `Waze upstream returned ${wazeRes.status}` });
    }

    const data = await wazeRes.json();
    const rawAlerts = Array.isArray(data.alerts) ? data.alerts : [];

    const police = rawAlerts
      .filter((a) => a.type === 'POLICE')
      .map((a) => {
        const alertLat = a.location?.y ?? a.y;
        const alertLng = a.location?.x ?? a.x;
        const distanceKm = haversineKm(lat, lng, alertLat, alertLng);
        const bearing = bearingFrom(lat, lng, alertLat, alertLng);
        return {
          id: a.uuid || a.id,
          subtype: a.subtype || 'POLICE',
          street: a.street || '',
          city: a.city || '',
          reliability: a.reliability ?? null,
          thumbsUp: a.nThumbsUp ?? 0,
          reportedMinutesAgo: a.pubMillis
            ? Math.round((Date.now() - a.pubMillis) / 60000)
            : null,
          distanceKm: Math.round(distanceKm * 10) / 10,
          bearing: bearing.compass,
          bearingDegrees: bearing.degrees,
          lat: alertLat,
          lng: alertLng,
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);

    res.json({ count: police.length, center: { lat, lng }, radiusKm, alerts: police });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal error', detail: err.message });
  }
});

app.get('/', (req, res) => res.send('Waze police alert proxy is running.'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Listening on ${PORT}`));
