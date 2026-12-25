/**
 * Solar position (P9-T3) via the NOAA solar-position algorithm. Given a project
 * location (lat/long), date, local clock time + timezone offset, returns the
 * sun's altitude (elevation above the horizon) and azimuth (degrees clockwise
 * from north). Pure + unit-tested against the physical noon identity
 * (elevation = 90 − |lat − declination| at solar noon).
 *
 * DA shadow studies use the **equinox 9am / 12 / 3pm** standard (`equinoxTimes`).
 */
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export interface GeoDate {
  year: number;
  month: number; // 1–12
  day: number;
}

export interface SolarInput {
  lat: number; // degrees, +N
  lon: number; // degrees, +E
  date: GeoDate;
  hour: number; // local clock hour (decimal, e.g. 14.5)
  tzOffset: number; // hours east of UTC (e.g. +10 for AEST)
}

export interface SolarPosition {
  altitude: number; // degrees above horizon (negative = below)
  azimuth: number; // degrees clockwise from north
  declination: number; // degrees
  equationOfTime: number; // minutes
}

/** Julian Day at 00:00 UTC of the date (+ fractional UTC hours). */
const julianDay = (date: GeoDate, hourUTC: number): number => {
  let y = date.year;
  let m = date.month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return (
    Math.floor(365.25 * (y + 4716)) +
    Math.floor(30.6001 * (m + 1)) +
    date.day +
    B -
    1524.5 +
    hourUTC / 24
  );
};

/** Declination (deg) + equation of time (min) for a Julian century. */
const solarGeometry = (T: number): { declination: number; eot: number } => {
  const L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(rad(M)) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * T) +
    Math.sin(rad(3 * M)) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const obliq0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const obliqCorr = obliq0 + 0.00256 * Math.cos(rad(omega));
  const declination = deg(Math.asin(Math.sin(rad(obliqCorr)) * Math.sin(rad(appLong))));
  const y2 = Math.tan(rad(obliqCorr / 2)) ** 2;
  const eot =
    4 *
    deg(
      y2 * Math.sin(rad(2 * L0)) -
        2 * e * Math.sin(rad(M)) +
        4 * e * y2 * Math.sin(rad(M)) * Math.cos(rad(2 * L0)) -
        0.5 * y2 * y2 * Math.sin(rad(4 * L0)) -
        1.25 * e * e * Math.sin(rad(2 * M)),
    );
  return { declination, eot };
};

/** The sun's altitude + azimuth for the given location/date/time. */
export const solarPosition = (input: SolarInput): SolarPosition => {
  const { lat, lon, date, hour, tzOffset } = input;
  const hourUTC = hour - tzOffset;
  const T = (julianDay(date, hourUTC) - 2451545.0) / 36525;
  const { declination, eot } = solarGeometry(T);

  // True solar time (minutes) → hour angle (degrees).
  const trueSolarMin = (hour * 60 + eot + 4 * lon - 60 * tzOffset) % 1440;
  let hourAngle = trueSolarMin / 4 - 180;
  if (hourAngle < -180) hourAngle += 360;

  const zenith = deg(
    Math.acos(
      Math.sin(rad(lat)) * Math.sin(rad(declination)) +
        Math.cos(rad(lat)) * Math.cos(rad(declination)) * Math.cos(rad(hourAngle)),
    ),
  );
  const altitude = 90 - zenith;

  // Azimuth (clockwise from north).
  let azimuth: number;
  const denom = Math.cos(rad(lat)) * Math.sin(rad(zenith));
  if (Math.abs(denom) < 1e-9) {
    azimuth = lat > declination ? 180 : 0;
  } else {
    const acAz = deg(Math.acos((Math.sin(rad(lat)) * Math.cos(rad(zenith)) - Math.sin(rad(declination))) / denom));
    azimuth = hourAngle > 0 ? (acAz + 180) % 360 : (540 - acAz) % 360;
  }

  return { altitude, azimuth, declination, equationOfTime: eot };
};

/** Local clock hour of solar noon for a location/date (decimal hours). */
export const solarNoonHour = (input: Omit<SolarInput, 'hour'>): number => {
  const T = (julianDay(input.date, 12 - input.tzOffset) - 2451545.0) / 36525;
  const { eot } = solarGeometry(T);
  return (720 - 4 * input.lon - eot) / 60 + input.tzOffset;
};

/** The 9am / 12 / 3pm equinox study times for a DA shadow set. */
export const equinoxTimes = (): number[] => [9, 12, 15];
