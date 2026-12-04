"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, login, logout, sessionCookieOptions } from "@/server/auth";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { clientIp, sessionToken } from "@/server/session";
import { HOME, LOGIN } from "@/lib/routes";

export async function loginAction(_: unknown, form: FormData): Promise<{ error?: string }> {
  const cfg = config();
  const creds = { login: String(form.get("login") ?? ""), password: String(form.get("password") ?? "") };
  const r = await login(db, creds, await clientIp(), { login: cfg.appLogin, password: cfg.appPassword });
  if (!r.ok) return { error: r.error };
  (await cookies()).set(SESSION_COOKIE, r.token, sessionCookieOptions());
  const next = String(form.get("next") ?? HOME);
  redirect(next.startsWith("/") && !next.startsWith("//") && next !== "/" ? next : HOME);
}

export async function logoutAction(): Promise<void> {
  await logout(db, await sessionToken());
  (await cookies()).delete({ name: SESSION_COOKIE, path: sessionCookieOptions().path });
  redirect(LOGIN);
}
