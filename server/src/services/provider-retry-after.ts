import { PROVIDER_RETRY_AFTER_MAX_SECONDS } from "@groktopus/shared";

export function providerRetryAt(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
  const deadline = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value);
  return Number.isFinite(deadline) && deadline > now ? Math.min(deadline, now + 24 * 3600_000) : undefined;
}

const shortWeekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const longWeekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function httpDateTimestamp(
  weekday: string,
  year: number,
  monthName: string,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number | undefined {
  const month = months.indexOf(monthName);
  if (month < 0 || hour > 23 || minute > 59 || second > 60
    || (second === 60 && (hour !== 23 || minute !== 59))) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second === 60 ? 59 : second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== (second === 60 ? 59 : second)
    || (weekday !== shortWeekdays[date.getUTCDay()] && weekday !== longWeekdays[date.getUTCDay()])) return undefined;
  return date.getTime() + (second === 60 ? 1_000 : 0);
}

// HTTP recipients accept IMF-fixdate and the two obsolete HTTP-date formats.
function parseHttpDate(value: string, now: number): number | undefined {
  const imfFixdate = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value);
  if (imfFixdate) {
    return httpDateTimestamp(imfFixdate[1]!, Number(imfFixdate[4]), imfFixdate[3]!, Number(imfFixdate[2]),
      Number(imfFixdate[5]), Number(imfFixdate[6]), Number(imfFixdate[7]));
  }
  const rfc850Date = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value);
  if (rfc850Date) {
    const currentYear = new Date(now).getUTCFullYear();
    let year = Math.floor(currentYear / 100) * 100 + Number(rfc850Date[4]);
    // RFC 850 dates more than 50 years ahead refer to the previous century.
    if (year > currentYear + 50) year -= 100;
    return httpDateTimestamp(rfc850Date[1]!, year, rfc850Date[3]!, Number(rfc850Date[2]),
      Number(rfc850Date[5]), Number(rfc850Date[6]), Number(rfc850Date[7]));
  }
  const asctimeDate = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}| \d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(value);
  if (asctimeDate) {
    return httpDateTimestamp(asctimeDate[1]!, Number(asctimeDate[7]), asctimeDate[2]!, Number(asctimeDate[3]),
      Number(asctimeDate[4]), Number(asctimeDate[5]), Number(asctimeDate[6]));
  }
  return undefined;
}

export function providerRetryAfterSeconds(value: string | null, now = Date.now()): number | undefined {
  const normalized = value?.replace(/^[\t ]+|[\t ]+$/g, "");
  if (!normalized) return undefined;
  if (/^\d+$/.test(normalized)) {
    const seconds = Number(normalized);
    return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= PROVIDER_RETRY_AFTER_MAX_SECONDS ? seconds : undefined;
  }
  const deadline = parseHttpDate(normalized, now);
  if (deadline === undefined || deadline <= now || deadline - now > PROVIDER_RETRY_AFTER_MAX_SECONDS * 1_000) return undefined;
  return Math.ceil((deadline - now) / 1_000);
}
