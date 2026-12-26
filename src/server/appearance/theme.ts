import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import {
  parseThemeMode,
  readThemeCookie,
  THEME_COOKIE,
  themeCookieOptions,
  type ThemeMode,
} from "@/lib/theme";
import { getSessionUser } from "@/server/auth/session";
import { withUser } from "@/server/db/client";

export async function readUserTheme(userId: string): Promise<ThemeMode | null> {
  return withUser(userId, async (tx) => {
    const rows = await tx.execute<{ theme: string }>(sql`
      select theme from user_preferences
      where user_id = current_setting('app.current_user_id', true)
    `);
    const value = rows[0]?.theme;
    return value === "dark" || value === "light" ? value : null;
  });
}

export async function writeUserTheme(userId: string, theme: ThemeMode): Promise<void> {
  await withUser(userId, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        ${theme},
        'grove',
        true,
        true
      )
      on conflict (user_id) do update set
        theme = excluded.theme,
        updated_at = now()
    `);
  });
}

/** Cookie wins for this browser; otherwise use the signed-in user's saved theme. */
export async function resolveRequestTheme(): Promise<ThemeMode> {
  const cookieStore = await cookies();
  const fromCookie = readThemeCookie(cookieStore.get(THEME_COOKIE)?.value);
  if (fromCookie) return fromCookie;
  const user = await getSessionUser();
  if (!user) return "light";
  return (await readUserTheme(user.id)) ?? "light";
}

export async function persistThemeCookie(theme: ThemeMode): Promise<void> {
  (await cookies()).set(THEME_COOKIE, parseThemeMode(theme), themeCookieOptions());
}

/** Restore the account theme into this browser when the cookie is missing. */
export async function syncThemeOnLogin(userId: string): Promise<void> {
  const jar = await cookies();
  const fromCookie = readThemeCookie(jar.get(THEME_COOKIE)?.value);
  if (fromCookie) {
    jar.set(THEME_COOKIE, fromCookie, themeCookieOptions());
    return;
  }
  const stored = (await readUserTheme(userId)) ?? "light";
  jar.set(THEME_COOKIE, stored, themeCookieOptions());
}
