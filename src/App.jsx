import React, { useState, useEffect, useCallback } from 'react';
import { MapContainer, TileLayer, Polyline, Marker, Popup, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';

// Fix for default marker icons in Leaflet
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

// ============================================================
// MAP CENTER COMPONENT (FIXED - was missing)
// ============================================================

const MapCenter = ({ center }) => {
  const map = useMap();
  useEffect(() => {
    if (center) map.setView(center, 15);
  }, [center, map]);
  return null;
};

const mapboxAccessToken = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN;
// ============================================================
// UTILITY FUNCTIONS (exactly matching Node.js)
// ============================================================

const calculateDistance = (lat1, lon1, lat2, lon2) => {
  try {
    const earthRadius = 6371;
    const lat1Rad = lat1 * Math.PI / 180;
    const lon1Rad = lon1 * Math.PI / 180;
    const lat2Rad = lat2 * Math.PI / 180;
    const lon2Rad = lon2 * Math.PI / 180;
    const dLat = lat2Rad - lat1Rad;
    const dLon = lon2Rad - lon1Rad;
    const a = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(lat1Rad) * Math.cos(lat2Rad) * Math.pow(Math.sin(dLon / 2), 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadius * c;
  } catch (e) {
    return 0;
  }
};

const calculateBearing = (lat1, lon1, lat2, lon2) => {
  const toRadians = (deg) => (deg * Math.PI) / 180;
  const toDegrees = (rad) => (rad * 180) / Math.PI;

  let dLon = toRadians(lon2 - lon1);
  lat1 = toRadians(lat1);
  lat2 = toRadians(lat2);

  let x = Math.sin(dLon) * Math.cos(lat2);
  let y = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  let bearing = toDegrees(Math.atan2(x, y));
  return (bearing + 360) % 360;
};

const offsetPointLeft = (original, bearing, distanceMeters) => {
  const earthRadius = 6371000;
  const toRadians = (deg) => (deg * Math.PI) / 180;
  const toDegrees = (rad) => (rad * 180) / Math.PI;

  const angularDistance = distanceMeters / earthRadius;
  const bearingRad = toRadians(bearing - 90);
  const latRad = toRadians(original.lat);
  const lonRad = toRadians(original.lng);

  const newLatRad = Math.asin(Math.sin(latRad) * Math.cos(angularDistance) +
    Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearingRad));

  const newLonRad = lonRad + Math.atan2(Math.sin(bearingRad) * Math.sin(angularDistance) * Math.cos(latRad),
    Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(newLatRad));

  return {
    lat: toDegrees(newLatRad),
    lng: toDegrees(newLonRad),
  };
};

const detectZigzag = (locations, threshold = 30) => {
  try {
    if (locations.length < 2) return { hasZigzag: false, avgDiff: 0 };

    let bearings = [];
    for (let i = 0; i < locations.length - 1; i++) {
      let lat1 = parseFloat(locations[i].location.coordinates[1]);
      let lon1 = parseFloat(locations[i].location.coordinates[0]);
      let lat2 = parseFloat(locations[i + 1].location.coordinates[1]);
      let lon2 = parseFloat(locations[i + 1].location.coordinates[0]);

      let time1 = locations[i].location_captured_on_timestamp;
      let time2 = locations[i + 1].location_captured_on_timestamp;
      let timeDiff = Math.abs(time1 - time2);
      let dist = calculateDistance(lat1, lon1, lat2, lon2);

      if (timeDiff < 10000 && dist > 0.050) {
        continue;
      }

      let bearing = calculateBearing(lat1, lon1, lat2, lon2);
      bearings.push(bearing);
    }

    if (bearings.length < 2) return { hasZigzag: false, avgDiff: 0 };

    let diffs = [];
    for (let i = 1; i < bearings.length; i++) {
      let diff = Math.abs(bearings[i] - bearings[i - 1]);
      if (diff > 180) diff = 360 - diff;
      diffs.push(diff);
    }

    let sumDiffs = diffs.reduce((a, b) => a + b, 0);
    let avgDiff = sumDiffs / diffs.length;

    return { hasZigzag: avgDiff > threshold, avgDiff: avgDiff };
  } catch (e) {
    console.error(e.toString());
    return { hasZigzag: false, avgDiff: 0 };
  }
};

const decodePolyline = (encoded) => {
  var index = 0, len = encoded.length;
  var lat = 0, lng = 0;
  var coordinates = [];

  while (index < len) {
    var shift = 0;
    var result = 0;
    var byte;

    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    shift = 0;
    result = 0;

    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);

    coordinates.push([lat * 1e-5, lng * 1e-5]);
  }

  return coordinates;
};

class KalmanLatLong {
  constructor(qMetresPerSecond) {
    this.qMetresPerSecond = qMetresPerSecond;
    this.minAccuracy = 1.0;
    this.lat = 0.0;
    this.lng = 0.0;
    this.variance = -1.0;
    this.timeStampMilliseconds = 0;
  }

  getTimeStamp() {
    return this.timeStampMilliseconds;
  }

  getLat() {
    return this.lat;
  }

  getLng() {
    return this.lng;
  }

  getAccuracy() {
    return this.variance > 0 ? Math.sqrt(this.variance) : this.minAccuracy;
  }

  setState(lat, lng, accuracy, timeStampMilliseconds) {
    this.lat = lat;
    this.lng = lng;
    this.variance = accuracy * accuracy;
    this.timeStampMilliseconds = timeStampMilliseconds;
  }

  process(latMeasurement, lngMeasurement, accuracy, timeStampMilliseconds) {
    let adjustedAccuracy = Math.max(accuracy, this.minAccuracy);

    if (this.variance < 0) {
      this.timeStampMilliseconds = timeStampMilliseconds;
      this.lat = latMeasurement;
      this.lng = lngMeasurement;
      this.variance = adjustedAccuracy * adjustedAccuracy;
    } else {
      let timeIncMilliseconds = timeStampMilliseconds - this.timeStampMilliseconds;

      if (timeIncMilliseconds > 0) {
        this.variance += (timeIncMilliseconds * this.qMetresPerSecond * this.qMetresPerSecond) / 1000.0;
        this.timeStampMilliseconds = timeStampMilliseconds;
      }

      let k = this.variance / (this.variance + adjustedAccuracy * adjustedAccuracy);
      this.lat += k * (latMeasurement - this.lat);
      this.lng += k * (lngMeasurement - this.lng);
      this.variance *= (1 - k);
    }
  }

  processSelectedPoints(selectedPoints) {
    let processedPoints = [];

    if (selectedPoints.length === 0) {
      return [];
    }

    selectedPoints.forEach((point) => {
      this.process(
        parseFloat(point.location.coordinates[1] || '0.0'),
        parseFloat(point.location.coordinates[0] || '0.0'),
        parseFloat(point.accuracy || '0.0'),
        point.location_captured_on_timestamp || 0
      );
      processedPoints.push({
        ...point,
        location: {
          ...point.location,
          coordinates: [this.lng, this.lat],
        },
        accuracy: this.getAccuracy().toString(),
        location_captured_on_timestamp: this.getTimeStamp(),
      });
    });

    return processedPoints;
  }
}

function getCoords(point) {
  const coords = point?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  return { lat: coords[1], lng: coords[0] };
}

function getTimestamp(point) {
  return point?.location_captured_on_timestamp ?? 0;
}

function removeGpsSpikes(points, {
  minSpikeDistKm = 0.3,
  snapBackRatio = 0.5,
  detourThreshold = 3.5,
  maxPasses = 5,
} = {}) {
  if (points.length < 3) return [...points];

  let result = [...points];

  for (let pass = 0; pass < maxPasses; pass++) {
    const spikeIndices = new Set();

    for (let i = 1; i < result.length - 1; i++) {
      let aIdx = i - 1;
      while (aIdx >= 0 && spikeIndices.has(aIdx)) aIdx--;
      if (aIdx < 0) continue;

      let cIdx = i + 1;
      while (cIdx < result.length && spikeIndices.has(cIdx)) cIdx++;
      if (cIdx >= result.length) continue;

      const coordA = getCoords(result[aIdx]);
      const coordB = getCoords(result[i]);
      const coordC = getCoords(result[cIdx]);

      if (!coordA || !coordB || !coordC) continue;

      const distAB = calculateDistance(coordA.lat, coordA.lng, coordB.lat, coordB.lng);
      const distBC = calculateDistance(coordB.lat, coordB.lng, coordC.lat, coordC.lng);
      const distAC = calculateDistance(coordA.lat, coordA.lng, coordC.lat, coordC.lng);

      if (distAB > minSpikeDistKm && distAC < distAB * snapBackRatio) {
        spikeIndices.add(i);
        continue;
      }

      if (distAC > 0.005 && distAB > minSpikeDistKm) {
        const detourRatio = (distAB + distBC) / distAC;
        if (detourRatio > detourThreshold) {
          spikeIndices.add(i);
          continue;
        }
      }

      const windowLats = [];
      const windowLngs = [];
      for (let w = Math.max(0, i - 5); w <= Math.min(result.length - 1, i + 5); w++) {
        if (w === i || spikeIndices.has(w)) continue;
        const wCoord = getCoords(result[w]);
        if (wCoord) {
          windowLats.push(wCoord.lat);
          windowLngs.push(wCoord.lng);
        }
      }
      if (windowLats.length >= 3) {
        windowLats.sort((a, b) => a - b);
        windowLngs.sort((a, b) => a - b);
        const medLat = windowLats[Math.floor(windowLats.length / 2)];
        const medLng = windowLngs[Math.floor(windowLngs.length / 2)];
        const distFromMedian = calculateDistance(coordB.lat, coordB.lng, medLat, medLng);
        if (distFromMedian > minSpikeDistKm) {
          spikeIndices.add(i);
          continue;
        }
      }
    }

    if (spikeIndices.size === 0) break;

    result = result.filter((_, i) => !spikeIndices.has(i));
  }

  if (result.length >= 3) {
    let sumLat = 0, sumLng = 0, count = 0;
    for (const p of result) {
      const coord = getCoords(p);
      if (coord) { sumLat += coord.lat; sumLng += coord.lng; count++; }
    }
    if (count > 0) {
      const centLat = sumLat / count;
      const centLng = sumLng / count;

      const firstCoord = getCoords(result[0]);
      if (firstCoord) {
        const distFirst = calculateDistance(firstCoord.lat, firstCoord.lng, centLat, centLng);
        if (distFirst > minSpikeDistKm * 2) {
          result.shift();
        }
      }

      if (result.length >= 2) {
        const lastCoord = getCoords(result[result.length - 1]);
        if (lastCoord) {
          const distLast = calculateDistance(lastCoord.lat, lastCoord.lng, centLat, centLng);
          if (distLast > minSpikeDistKm * 2) {
            result.pop();
          }
        }
      }
    }
  }

  return result;
}

function deduplicateStationary(points, {
  stationaryRadiusM = 100,
  movingSpeedThresholdKmh = 4.0,
  maxSpeedKmh = 180.0,
  minDistM = 25,
  minTimeMs = 15000,
} = {}) {
  if (points.length < 2) return [...points];

  const out = [];
  let anchor = points[0];
  out.push(anchor);

  for (let i = 1; i < points.length; i++) {
    const curr = points[i];

    const anchorCoord = getCoords(anchor);
    const currCoord = getCoords(curr);
    if (!anchorCoord || !currCoord) continue;

    const distFromAnchorM = calculateDistance(anchorCoord.lat, anchorCoord.lng, currCoord.lat, currCoord.lng) * 1000;
    const anchorTime = getTimestamp(anchor);
    const currTime = getTimestamp(curr);
    const timeMs = Math.abs(currTime - anchorTime);

    let speedKmh = 0;
    if (timeMs > 0) {
      speedKmh = (distFromAnchorM / 1000) / (timeMs / 3_600_000);
    }

    const lastAccepted = out[out.length - 1];
    const lastCoord = getCoords(lastAccepted);
    let distFromLastM = distFromAnchorM;
    if (lastCoord) {
      distFromLastM = calculateDistance(lastCoord.lat, lastCoord.lng, currCoord.lat, currCoord.lng) * 1000;
    }

    if (speedKmh > maxSpeedKmh) continue;
    if (distFromAnchorM < stationaryRadiusM && speedKmh < movingSpeedThresholdKmh) continue;

    if (distFromLastM >= minDistM && timeMs >= minTimeMs) {
      out.push(curr);
      anchor = curr;
    }
  }

  const lastOut = out[out.length - 1];
  const lastPoint = points[points.length - 1];
  const lastOutCoord = getCoords(lastOut);
  const lastPointCoord = getCoords(lastPoint);
  if (lastOutCoord && lastPointCoord) {
    const endDist = calculateDistance(lastOutCoord.lat, lastOutCoord.lng, lastPointCoord.lat, lastPointCoord.lng) * 1000;
    if (endDist > stationaryRadiusM) out.push(lastPoint);
  } else {
    out.push(lastPoint);
  }

  return out;
}

function filterGpsPoints(points) {
  const despiked = removeGpsSpikes(points);
  const filtered = deduplicateStationary(despiked);
  return filtered;
}

// ============================================================
// MAIN PROCESSING LOGIC (exactly matching Node.js)
// ============================================================

/**
 * Converts raw API data array into internal location format
 * matching what the Node.js backend expects.
 */
const toInternalFormat = (rawData) => {
  const result = [];
  for (const element of rawData) {
    const coords = element?.location?.coordinates;
    if (Array.isArray(coords) && coords.length === 2) {
      const lon = coords[0];
      const lat = coords[1];
      if (lon === 0 && lat === 0) continue;
      result.push({
        location: {
          type: 'Point',
          coordinates: [lon, lat],
        },
        accuracy: element.accuracy || 0,
        location_captured_on: element.location_captured_on || '',
        location_captured_on_timestamp: element.location_captured_on_timestamp || 0,
        location_captured_for: element.location_captured_for || '',
        location_captured_for_id: element.location_captured_for_id || '',
      });
    }
  }
  return result;
};

/**
 * Main processing function - EXACT match to Node.js getTotalDistanceTravelled
 */
const getTotalDistanceTravelled = async (type, routeDetails, routeId = null) => {
  let rawTotalDistanceKM = 0.0;
  let totalDistanceKM = 0.0;
  let isOfflineTrip = false;
  let cleanedRouteDetails = [];

  try {
    // Step 2: Calculate raw total distance and check for offline trip
    for (let index = 1; index < routeDetails.length; index++) {
      const prevRouteDetail = routeDetails[index - 1];
      const currentRouteDetail = routeDetails[index];

      const lat1 = parseFloat(prevRouteDetail.location.coordinates[1] || '0.0');
      const lon1 = parseFloat(prevRouteDetail.location.coordinates[0] || '0.0');
      const lat2 = parseFloat(currentRouteDetail.location.coordinates[1] || '0.0');
      const lon2 = parseFloat(currentRouteDetail.location.coordinates[0] || '0.0');

      const distance = calculateDistance(lat1, lon1, lat2, lon2);
      rawTotalDistanceKM += distance;

      if (distance > 1) {
        isOfflineTrip = true;
      }
    }

    // Step 3: Detect zigzag pattern
    const { hasZigzag, avgDiff } = detectZigzag(routeDetails, 40);
    const zigzagThreshold = 40;

    if (avgDiff < zigzagThreshold) {
      // Use raw data
      console.log('Using raw data logic without zigzag pattern');
      
      for (let index = 0; index < routeDetails.length; index++) {
        const currentRouteDetail = routeDetails[index];
        const currentRouteDetailLat = currentRouteDetail.location.coordinates[1];
        const currentRouteDetailLong = currentRouteDetail.location.coordinates[0];

        cleanedRouteDetails.push({
          "location": {
            "type": "Point",
            "coordinates": [currentRouteDetailLong.toString(), currentRouteDetailLat.toString()]
          },
          "location_captured_on": currentRouteDetail.location_captured_on || "",
          "location_captured_on_timestamp": currentRouteDetail.location_captured_on_timestamp || 0,
          "location_captured_for": currentRouteDetail.location_captured_for || "",
          "location_captured_for_id": currentRouteDetail.location_captured_for_id || "",
        });
      }

      totalDistanceKM = rawTotalDistanceKM;

    } else {
      // Complex logic with zigzag or offline
      if (hasZigzag || isOfflineTrip || (rawTotalDistanceKM < 5 && avgDiff > 30)) {
        let processedRouteDetails_1 = [];
        let processedRouteDetails_2 = [];
        let processedRouteDetails_3 = [];
        let processedRouteDetails_4 = [];

        // Apply Kalman filter (spike removal disabled to match backend)
        // const despikedRouteDetails = filterGpsPoints(routeDetails);
        const kalmanFilter = new KalmanLatLong(3.0);
        processedRouteDetails_1 = kalmanFilter.processSelectedPoints(routeDetails);

        // Threshold-based thinning
        let lastValidRouteDetail = processedRouteDetails_1[0];
        processedRouteDetails_2 = [processedRouteDetails_1[0]];

        for (let i = 1; i < processedRouteDetails_1.length; i++) {
          const currentRouteDetail = processedRouteDetails_1[i];

          let thresholdKm = 0.300;
          if (rawTotalDistanceKM < 5.0 && avgDiff < 30) {
            thresholdKm = 0.200;
          } else if (rawTotalDistanceKM > 5.0 && rawTotalDistanceKM < 50) {
            thresholdKm = 0.300;
          } else if (rawTotalDistanceKM > 50 && avgDiff < 10) {
            thresholdKm = 1;
          } else if (rawTotalDistanceKM < 5.0 && avgDiff > 30) {
            thresholdKm = 0.250;
          }

          const distance = calculateDistance(
            parseFloat(lastValidRouteDetail.location.coordinates[1] || '0.0'),
            parseFloat(lastValidRouteDetail.location.coordinates[0] || '0.0'),
            parseFloat(currentRouteDetail.location.coordinates[1] || '0.0'),
            parseFloat(currentRouteDetail.location.coordinates[0] || '0.0')
          );

          if (distance > thresholdKm) {
            processedRouteDetails_2.push(currentRouteDetail);
            lastValidRouteDetail = currentRouteDetail;
          }
        }

        // Ensure the last point is included
        if (processedRouteDetails_1.length > 0 &&
          processedRouteDetails_2[processedRouteDetails_2.length - 1] !== processedRouteDetails_1[processedRouteDetails_1.length - 1]) {
          processedRouteDetails_2.push(processedRouteDetails_1[processedRouteDetails_1.length - 1]);
        }

        // ORS Snap
        let radius = type === "full_day_tracking" ? 100 : 50;
        const requestBody = {
          "radius": radius,
          "locations": processedRouteDetails_2.map(e => [e.location.coordinates[0], e.location.coordinates[1]]),
        };

        const response = await fetch('https://routemap.getfieldy.com/ors/v2/snap/driving-car', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Accept': 'application/json, application/geo+json, application/gpx+xml, img/png; charset=utf-8',
          },
          body: JSON.stringify(requestBody),
        });

        const geoData = await response.json();
        let locations = geoData['locations'];
        let processedLocations = locations.filter(item => item !== null);

        let validLocations = [];

        if (processedLocations.length < 2) {
          validLocations.push({ location: [processedRouteDetails_2[0].location.coordinates[0], processedRouteDetails_2[0].location.coordinates[1]] });
          validLocations.push({ location: [processedRouteDetails_2[processedRouteDetails_2.length - 1].location.coordinates[0], processedRouteDetails_2[processedRouteDetails_2.length - 1].location.coordinates[1]] });
        } else {
          validLocations = processedLocations;
        }

        validLocations.forEach((data) => {
          if (data) {
            processedRouteDetails_3.push({
              location: {
                type: 'Point',
                coordinates: [data['location'][0], data['location'][1]]
              }
            });
          }
        });

        // Path offset
        let processedRouteDetailsForOffset = processedRouteDetails_3.length < 2 ? processedRouteDetails_2 : processedRouteDetails_3;
        let offsetPoints = [];

        if (processedRouteDetailsForOffset.length > 0) {
          offsetPoints.push(processedRouteDetailsForOffset[0]);
        }

        for (let i = 0; i < processedRouteDetailsForOffset.length - 1; i++) {
          const pointA = {
            lat: parseFloat(processedRouteDetailsForOffset[i].location.coordinates[1] || '0.0'),
            lng: parseFloat(processedRouteDetailsForOffset[i].location.coordinates[0] || '0.0')
          };
          const pointB = {
            lat: parseFloat(processedRouteDetailsForOffset[i + 1].location.coordinates[1] || '0.0'),
            lng: parseFloat(processedRouteDetailsForOffset[i + 1].location.coordinates[0] || '0.0')
          };
          const bearing = calculateBearing(pointA.lat, pointA.lng, pointB.lat, pointB.lng);
          const shiftedPoint = offsetPointLeft(pointA, bearing, 12);
          offsetPoints.push({
            ...processedRouteDetailsForOffset[i],
            location: {
              ...processedRouteDetailsForOffset[i].location,
              coordinates: [shiftedPoint.lng, shiftedPoint.lat]
            }
          });
        }

        if (processedRouteDetailsForOffset.length > 0) {
          offsetPoints.push(processedRouteDetailsForOffset[processedRouteDetailsForOffset.length - 1]);
        }

        processedRouteDetails_4 = offsetPoints;

        // Mapbox distance calculation
        let totalDistanceMeter = 0.0;

        for (let i = 0; i < processedRouteDetails_4.length; i += 25) {
          let segment = processedRouteDetails_4.slice(i, Math.min(i + 25, processedRouteDetails_4.length));
          let waypoints = segment.map(val => `${val.location.coordinates[0]},${val.location.coordinates[1]}`).join(";");

          if (segment.length > 2) {
            let url = `https://api.mapbox.com/directions/v5/mapbox/walking/${waypoints}?access_token=${mapboxAccessToken}`;
            const mapBoxResponse = await fetch(url);
            const mapBoxData = await mapBoxResponse.json();

            totalDistanceMeter += mapBoxData.routes[0].distance;
            const decodedPolyline = decodePolyline(mapBoxData.routes[0].geometry);

            for (let index = 0; index < decodedPolyline.length; index++) {
              const currentRouteDetail = decodedPolyline[index];
              cleanedRouteDetails.push({
                "location": {
                  "type": "Point",
                  "coordinates": [currentRouteDetail[1].toString(), currentRouteDetail[0].toString()]
                },
                "location_captured_on": "",
                "location_captured_on_timestamp": 0,
                "location_captured_for": "",
                "location_captured_for_id": "",
              });
            }
          }
        }

        totalDistanceKM = totalDistanceMeter / 1000;
        
      } else {
        // Non-zigzag with distance adjustment
        for (let index = 0; index < routeDetails.length; index++) {
          const currentRouteDetail = routeDetails[index];
          cleanedRouteDetails.push({
            "location": {
              "type": "Point",
              "coordinates": [currentRouteDetail.location.coordinates[0].toString(), currentRouteDetail.location.coordinates[1].toString()]
            },
            "location_captured_on": "",
            "location_captured_on_timestamp": 0,
            "location_captured_for": "",
            "location_captured_for_id": "",
          });
        }

        totalDistanceKM = rawTotalDistanceKM;

        if (avgDiff > 30) {
          totalDistanceKM += 0.07 * rawTotalDistanceKM;
        } else if (avgDiff > 50) {
          totalDistanceKM += 0.08 * rawTotalDistanceKM;
        } else if (avgDiff < 10) {
          totalDistanceKM += 0.01 * rawTotalDistanceKM;
        } else if (avgDiff > 10) {
          totalDistanceKM += 0.03 * rawTotalDistanceKM;
        }
      }
    }

  } catch (error) {
    console.error('Error in getTotalDistanceTravelled:', error);
    throw error;
  }

  return {
    'total_distance_km': parseFloat(totalDistanceKM.toFixed(2)),
    'cleaned_route_details': cleanedRouteDetails
  };
};

// ============================================================
// MAIN COMPONENT
// ============================================================

const MapTracker = () => {
  const [loading, setLoading] = useState(true);
  const [rawPoints, setRawPoints] = useState([]);
  const [cleanedPoints, setCleanedPoints] = useState([]);
  const [mapboxPoints, setMapboxPoints] = useState([]);
  const [totalDistance, setTotalDistance] = useState(0);
  const [center, setCenter] = useState([13.0827, 80.2707]);

  const [userId, setUserId] = useState('96ebf3ec-fa9f-4c43-bd73-0cff89fc4fd6');
  const [date, setDate] = useState('2026-12-21');


  const fetchMapData = useCallback(async () => {
    try {
      setLoading(true);

      const response = await fetch(
        `https://api.getfieldy.com/route/map/debug/full-day-tracking/${userId}/${date}`
      );

      if (!response.ok) throw new Error('Failed to fetch data');

      const json = await response.json();
      await processPoints(json);
    } catch (error) {
      console.error('Error fetching map data:', error);
      alert('Error loading map data. Check console for details.');
    } finally {
      setLoading(false);
    }
  }, [userId, date]);

  const processPoints = async (body) => {
    const rawData = body?.data;
    if (!Array.isArray(rawData)) return;

    const routeDetails = toInternalFormat(rawData);
    console.log('After removing 0,0 lat long data length:', routeDetails.length);

    // Store raw points for display
    const rawDisplayPoints = routeDetails.map((rd) => ({
      lat: rd.location.coordinates[1],
      lng: rd.location.coordinates[0],
    }));
    setRawPoints(rawDisplayPoints);

    if (routeDetails.length < 2) return;

    const result = await getTotalDistanceTravelled('full_day_tracking', routeDetails);
    
    // Store cleaned points for display and markers
    setCleanedPoints(result.cleaned_route_details);
    
    // Set mapbox points for display
    const mapboxDisplay = result.cleaned_route_details.map((rd) => [
      parseFloat(rd.location.coordinates[1]),
      parseFloat(rd.location.coordinates[0])
    ]);
    setMapboxPoints(mapboxDisplay);
    
    setTotalDistance(result.total_distance_km);
    
    if (result.cleaned_route_details.length > 0) {
      setCenter([
        parseFloat(result.cleaned_route_details[0].location.coordinates[1]),
        parseFloat(result.cleaned_route_details[0].location.coordinates[0])
      ]);
    }
  };

  useEffect(() => {
    fetchMapData();
  }, [fetchMapData]);

  const rawPolyline = rawPoints.map(p => [p.lat, p.lng]);
  const mapboxPolyline = mapboxPoints.map(p => [p[0], p[1]]);

  return (
    <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          padding: '16px',
          background: '#f5f5f5',
          borderBottom: '2px solid #ddd',
          display: 'flex',
          gap: '12px',
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <input
          type="text"
          placeholder="User ID"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          style={{ padding: '8px', borderRadius: '4px', border: '1px solid #ccc', minWidth: '200px' }}
        />
        <input
          type="text"
          placeholder="Date (YYYY-MM-DD)"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          style={{ padding: '8px', borderRadius: '4px', border: '1px solid #ccc', minWidth: '150px' }}
        />
        <button
          onClick={fetchMapData}
          disabled={loading}
          style={{
            padding: '8px 16px',
            background: '#4CAF50',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: loading ? 'not-allowed' : 'pointer',
            opacity: loading ? 0.6 : 1,
          }}
        >
          {loading ? 'Loading...' : 'Load Map'}
        </button>
        <div style={{ marginLeft: 'auto', fontWeight: 'bold' }}>
          Distance: {totalDistance.toFixed(2)} km
        </div>
      </div>

      <div style={{ flex: 1, position: 'relative' }}>
        {loading ? (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              fontSize: '24px',
              fontWeight: 'bold',
            }}
          >
            Loading...
          </div>
        ) : (
          <MapContainer center={center} zoom={15} style={{ width: '100%', height: '100%' }}>
            <TileLayer
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            />
            <MapCenter center={center} />

            {/* Red: Raw points */}
            {rawPolyline.length > 0 && (
              <Polyline positions={rawPolyline} color="red" weight={3} opacity={0.5} />
            )}

            {/* Green: Final Mapbox route */}
            {mapboxPolyline.length > 0 && (
              <Polyline positions={mapboxPolyline} color="green" weight={5} opacity={0.8} />
            )}

            {/* Markers */}
            {cleanedPoints.length > 0 && (
              <>
                <Marker
                  position={[
                    parseFloat(cleanedPoints[0].location.coordinates[1]),
                    parseFloat(cleanedPoints[0].location.coordinates[0]),
                  ]}
                >
                  <Popup>Start Point</Popup>
                </Marker>
                <Marker
                  position={[
                    parseFloat(cleanedPoints[cleanedPoints.length - 1].location.coordinates[1]),
                    parseFloat(cleanedPoints[cleanedPoints.length - 1].location.coordinates[0]),
                  ]}
                >
                  <Popup>End Point</Popup>
                </Marker>
              </>
            )}
          </MapContainer>
        )}
      </div>
    </div>
  );
};

export default MapTracker;