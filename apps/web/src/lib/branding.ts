/**
 * Single source of truth for white-label branding.
 *
 * To rebrand the entire app for a new company (login, password-reset/activation
 * screens, sidebar, footer, browser tab title, favicon, and web manifest),
 * replace the files inside `apps/web/branding/` and restart/rebuild Vite:
 *
 *   apps/web/branding/
 *     brand.json         (text, version, copyright, colors, asset filenames)
 *     logo-login.png     (login screen logo)
 *     logo-sidebar.png   (sidebar logo)
 *     favicon.svg        (browser tab icon)
 *
 * Optional per-environment overrides can still be set via VITE_* env vars
 * in `apps/web/.env` (or CI build env) without modifying `brand.json`.
 */
import brandConfig from "../../branding/brand.json";
import { isSafeImageUrl } from "./validation";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

function str(raw: unknown, fallback: string): string {
  const v = typeof raw === "string" ? raw.trim() : "";
  return v || fallback;
}

function safeAssetName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.includes("/") || clean.includes("\\") || clean.includes("..")) {
    return "";
  }
  return clean;
}

function logoUrl(rawOverride: unknown, fileName: string): string {
  const v = typeof rawOverride === "string" ? rawOverride.trim() : "";
  if (v && isSafeImageUrl(v)) return v;
  const safe = safeAssetName(fileName);
  return safe ? `${BASE}/brand-assets/${encodeURIComponent(safe)}` : "";
}

export const BRANDING = {
  appName: str(import.meta.env.VITE_APP_NAME, brandConfig.appName),
  appShortName: str(import.meta.env.VITE_APP_SHORT_NAME, brandConfig.appShortName),
  companyName: str(import.meta.env.VITE_COMPANY_NAME, brandConfig.companyName),
  companyLegalName: str(import.meta.env.VITE_COMPANY_LEGAL_NAME, brandConfig.companyLegalName),
  copyrightYear: str(import.meta.env.VITE_COPYRIGHT_YEAR, brandConfig.copyrightYear),
  appVersion: str(import.meta.env.VITE_APP_VERSION, brandConfig.appVersion),
  description: str(import.meta.env.VITE_APP_DESCRIPTION, brandConfig.description),
  themeColor: str(import.meta.env.VITE_THEME_COLOR, brandConfig.themeColor),
  backgroundColor: str(import.meta.env.VITE_BACKGROUND_COLOR, brandConfig.backgroundColor),
  logoLoginUrl: logoUrl(import.meta.env.VITE_LOGO_LOGIN_URL, brandConfig.logoLoginFile),
  logoSidebarUrl: logoUrl(import.meta.env.VITE_LOGO_SIDEBAR_URL, brandConfig.logoSidebarFile),
} as const;
