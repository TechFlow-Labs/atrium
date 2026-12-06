import { describe, expect, it } from "vitest";
import {
  calendarDateInTimeZone,
  dailyDayHref,
  dailyTaskOnDay,
  formatDailyDayLabel,
  isCalendarDate,
  resolveDailyDay,
  shiftCalendarDate,
} from "@/lib/daily-tasks";

describe("daily task days", () => {
  const today = "2026-12-06";

  it("keeps open tasks on today and closed tasks on the day they were closed", () => {
    expect(dailyTaskOnDay({ status: "open", closedOn: null }, today, today)).toBe(true);
    expect(dailyTaskOnDay({ status: "open", closedOn: null }, "2026-12-05", today)).toBe(false);
    expect(dailyTaskOnDay({ status: "done", closedOn: "2026-12-05" }, "2026-12-05", today)).toBe(true);
    expect(dailyTaskOnDay({ status: "done", closedOn: "2026-12-05" }, today, today)).toBe(false);
    expect(dailyTaskOnDay({ status: "dropped", closedOn: today }, today, today)).toBe(true);
    expect(dailyTaskOnDay({ status: "dropped", closedOn: today }, "2026-12-07", today)).toBe(false);
  });

  it("rejects future and invalid days", () => {
    expect(isCalendarDate("2026-12-06")).toBe(true);
    expect(isCalendarDate("2026-02-31")).toBe(false);
    expect(resolveDailyDay("2026-12-07", today)).toBe(today);
    expect(resolveDailyDay("yesterday", today)).toBe(today);
    expect(resolveDailyDay("2026-12-01", today)).toBe("2026-12-01");
  });

  it("shifts calendar dates without drifting across months", () => {
    expect(shiftCalendarDate("2026-12-01", -1)).toBe("2026-11-30");
    expect(shiftCalendarDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(dailyDayHref(today, today)).toBe("/today");
    expect(dailyDayHref("2026-12-05", today)).toBe("/today?day=2026-12-05");
    expect(formatDailyDayLabel("2026-12-06")).toBe("Sunday, December 6, 2026");
  });

  it("uses the timezone calendar day, not the UTC date", () => {
    const lateUtc = new Date("2026-12-06T23:30:00.000Z");
    expect(calendarDateInTimeZone(lateUtc, "UTC")).toBe("2026-12-06");
    expect(calendarDateInTimeZone(lateUtc, "Europe/Athens")).toBe("2026-12-07");
    expect(calendarDateInTimeZone(lateUtc, "Not/AZone")).toBe("2026-12-06");
  });
});
