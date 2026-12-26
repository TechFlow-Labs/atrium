import { describe, expect, it } from "vitest";
import {
  parseThemeMode,
  readThemeCookie,
  THEME_COOKIE,
  THEME_COOKIE_MAX_AGE,
  themeCookieOptions,
} from "@/lib/theme";

describe("theme persistence", () => {
  it("reads only explicit light or dark cookie values", () => {
    expect(readThemeCookie("dark")).toBe("dark");
    expect(readThemeCookie("light")).toBe("light");
    expect(readThemeCookie(undefined)).toBeNull();
    expect(readThemeCookie("system")).toBeNull();
    expect(parseThemeMode("dark")).toBe("dark");
    expect(parseThemeMode(undefined)).toBe("light");
  });

  it("stores the browser theme cookie for a year", () => {
    expect(THEME_COOKIE).toBe("atrium_theme");
    expect(themeCookieOptions()).toEqual({
      path: "/",
      sameSite: "lax",
      maxAge: THEME_COOKIE_MAX_AGE,
    });
    expect(THEME_COOKIE_MAX_AGE).toBe(60 * 60 * 24 * 365);
  });
});
