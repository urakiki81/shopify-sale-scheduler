/**
 * Computes Gregorian Easter Sunday for a given year (Meeus/Jones/Butcher algorithm).
 */
function getEasterDate(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/**
 * Returns the Nth weekday (0 = Sun ... 6 = Sat) of a month (1-indexed).
 */
function getNthWeekdayOfMonth(
  year: number,
  month1Indexed: number,
  weekday: number,
  nth: number,
): Date {
  const first = new Date(year, month1Indexed - 1, 1);
  const offset = (weekday - first.getDay() + 7) % 7;
  return new Date(year, month1Indexed - 1, 1 + offset + (nth - 1) * 7);
}

/**
 * Returns the last weekday (0 = Sun ... 6 = Sat) of a month (1-indexed).
 */
function getLastWeekdayOfMonth(
  year: number,
  month1Indexed: number,
  weekday: number,
): Date {
  const last = new Date(year, month1Indexed, 0);
  const offset = (last.getDay() - weekday + 7) % 7;
  return new Date(year, month1Indexed - 1, last.getDate() - offset);
}

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * Builds a YYYY-MM-DD -> Holiday Name map matching the WooCommerce Sale Scheduler plugin's
 * retail holidays for surrounding years.
 */
export function buildRetailHolidaysMap(
  centerYear: number = new Date().getFullYear(),
): Record<string, string> {
  const map: Record<string, string> = {};

  for (let yr = centerYear - 2; yr <= centerYear + 5; yr++) {
    const thanksgiving = getNthWeekdayOfMonth(yr, 11, 4, 4); // 4th Thursday of Nov
    const blackFriday = addDays(thanksgiving, 1);
    const cyberMonday = addDays(thanksgiving, 4);

    const easter = getEasterDate(yr);
    const goodFriday = addDays(easter, -2);

    const mothersDay = getNthWeekdayOfMonth(yr, 5, 0, 2); // 2nd Sunday of May
    const memorialDay = getLastWeekdayOfMonth(yr, 5, 1); // Last Monday of May
    const fathersDay = getNthWeekdayOfMonth(yr, 6, 0, 3); // 3rd Sunday of June
    const laborDay = getNthWeekdayOfMonth(yr, 9, 1, 1); // 1st Monday of Sep

    map[`${yr}-01-01`] = "New Year's Day";
    map[`${yr}-02-14`] = "Valentine's Day";
    map[`${yr}-03-17`] = "St. Patrick's";
    map[fmtDate(goodFriday)] = "Good Friday";
    map[fmtDate(easter)] = "Easter";
    map[fmtDate(mothersDay)] = "Mother's Day";
    map[fmtDate(memorialDay)] = "Memorial Day";
    map[fmtDate(fathersDay)] = "Father's Day";
    map[`${yr}-07-04`] = "4th of July";
    map[fmtDate(laborDay)] = "Labor Day";
    map[`${yr}-10-31`] = "Halloween";
    map[`${yr}-11-11`] = "Singles' Day (11.11)";
    map[fmtDate(thanksgiving)] = "Thanksgiving";
    map[fmtDate(blackFriday)] = "Black Friday";
    map[fmtDate(cyberMonday)] = "Cyber Monday";
    map[`${yr}-12-24`] = "Christmas Eve";
    map[`${yr}-12-25`] = "Christmas";
    map[`${yr}-12-26`] = "Boxing Day";
    map[`${yr}-12-31`] = "New Year's Eve";
  }

  return map;
}
