export type DailyTaskStatus = "open" | "done" | "dropped";

export type DailyIssueOption = {
  id: string;
  title: string;
  projectName: string;
  status: string;
};

export type DailyTaskIssue = {
  id: string;
  title: string;
  projectName: string;
};

export type DailyTaskItem = {
  id: string;
  title: string;
  status: DailyTaskStatus;
  closedOn: string | null;
  issue: DailyTaskIssue | null;
};

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

export function calendarDateInTimeZone(now: Date, timeZone: string): string {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) return now.toISOString().slice(0, 10);
  return `${year}-${month}-${day}`;
}

export function shiftCalendarDate(isoDate: string, deltaDays: number): string {
  if (!isCalendarDate(isoDate)) throw new Error("Invalid day");
  const [year, month, day] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day! + deltaDays));
  const nextMonth = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(utc.getUTCDate()).padStart(2, "0");
  return `${utc.getUTCFullYear()}-${nextMonth}-${nextDay}`;
}

export function formatDailyDayLabel(isoDate: string): string {
  if (!isCalendarDate(isoDate)) return isoDate;
  const [year, month, day] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day!, 12));
  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(utc);
}

/** Open tasks belong to today only. Closed tasks stay on closedOn. */
export function dailyTaskOnDay(
  task: { status: DailyTaskStatus; closedOn: string | null },
  day: string,
  today: string,
): boolean {
  if (task.status === "open") return day === today;
  return task.closedOn === day;
}

export function resolveDailyDay(requested: string | undefined | null, today: string): string {
  const value = requested?.trim() ?? "";
  if (!isCalendarDate(value)) return today;
  if (value > today) return today;
  return value;
}

export function dailyDayHref(day: string, today: string): string {
  if (day === today) return "/today";
  return `/today?day=${day}`;
}
