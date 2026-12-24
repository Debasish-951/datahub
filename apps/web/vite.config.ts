import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "fs";
import path from "path";

const webRoot = path.resolve(import.meta.dirname);
const brandingDir = path.resolve(webRoot, "branding");
const brandJsonPath = path.resolve(brandingDir, "brand.json");

interface BrandConfig {
  appName: string;
  appShortName: string;
  companyName: string;
  companyLegalName: string;
  copyrightYear: string;
  appVersion: string;
  description: string;
  themeColor: string;
  backgroundColor: string;
  logoLoginFile: string;
  logoSidebarFile: string;
  faviconFile: string;
}

const MIME_BY_EXT: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeAssetName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.includes("/") || clean.includes("\\") || clean.includes("..") || clean.includes("\0")) {
    return "";
  }
  return clean;
}

function readBrand(env: Record<string, string>): BrandConfig {
  const raw = JSON.parse(fs.readFileSync(brandJsonPath, "utf8")) as Partial<BrandConfig>;
  const pick = (envKey: string, value: string | undefined, fallback = ""): string => {
    const fromEnv = (process.env[envKey] ?? env[envKey] ?? "").trim();
    if (fromEnv) return fromEnv;
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  };
  return {
    appName: pick("VITE_APP_NAME", raw.appName, "Integrated Suite"),
    appShortName: pick("VITE_APP_SHORT_NAME", raw.appShortName, "IS"),
    companyName: pick("VITE_COMPANY_NAME", raw.companyName, "Web Synergies"),
    companyLegalName: pick("VITE_COMPANY_LEGAL_NAME", raw.companyLegalName, "Web Synergies Pvt Ltd"),
    copyrightYear: pick("VITE_COPYRIGHT_YEAR", raw.copyrightYear, "2026"),
    appVersion: pick("VITE_APP_VERSION", raw.appVersion, "1.0.0"),
    description: pick("VITE_APP_DESCRIPTION", raw.description, ""),
    themeColor: pick("VITE_THEME_COLOR", raw.themeColor, "#2563eb"),
    backgroundColor: pick("VITE_BACKGROUND_COLOR", raw.backgroundColor, "#0b1120"),
    logoLoginFile: safeAssetName(raw.logoLoginFile ?? "logo-login.png"),
    logoSidebarFile: safeAssetName(raw.logoSidebarFile ?? "logo-sidebar.png"),
    faviconFile: safeAssetName(raw.faviconFile ?? "favicon.svg"),
  };
}

function buildManifest(brand: BrandConfig, normalizedBase: string): string {
  const faviconMime = MIME_BY_EXT[path.extname(brand.faviconFile).toLowerCase()];
  const icons = brand.faviconFile
    ? [{ src: `${normalizedBase}brand-assets/${encodeURIComponent(brand.faviconFile)}`, sizes: "any", type: faviconMime || "image/png" }]
    : [];
  return JSON.stringify(
    {
      name: brand.appName,
      short_name: brand.appShortName,
      description: brand.description,
      start_url: normalizedBase,
      display: "standalone",
      background_color: brand.backgroundColor,
      theme_color: brand.themeColor,
      icons,
    },
    null,
    2,
  );
}

/**
 * Single-folder white-label branding plugin backed by `apps/web/branding/`.
 * - Injects <title>, theme-color, favicon, and manifest link into index.html
 * - Serves /brand-assets/* and /manifest.webmanifest during dev (with live reload)
 * - Emits brand-assets/* and manifest.webmanifest into dist/public on build
 */
function brandingPlugin(basePath: string, env: Record<string, string>): Plugin {
  const normalizedBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
  const brandingPrefix = `${normalizedBase}brand-assets/`;
  const manifestUrl = `${normalizedBase}manifest.webmanifest`;

  return {
    name: "datahub-branding",
    transformIndexHtml(html) {
      const brand = readBrand(env);
      const faviconMime = MIME_BY_EXT[path.extname(brand.faviconFile).toLowerCase()] ?? "image/png";
      const faviconHref = brand.faviconFile
        ? `${brandingPrefix}${encodeURIComponent(brand.faviconFile)}`
        : "";

      return html
        .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(brand.appName)}</title>`)
        .replace(
          /<meta\s+name="theme-color"\s+content="[^"]*"\s*\/?>/,
          `<meta name="theme-color" content="${escapeHtml(brand.themeColor)}" />`,
        )
        .replace(
          /<link\s+rel="manifest"\s+href="[^"]*"\s*\/?>/,
          `<link rel="manifest" href="${escapeHtml(manifestUrl)}" />`,
        )
        .replace(
          /<link\s+rel="icon"[^>]*\/?>/,
          faviconHref
            ? `<link rel="icon" type="${escapeHtml(faviconMime)}" href="${escapeHtml(faviconHref)}" />`
            : "",
        );
    },
    configureServer(server) {
      server.watcher.add(brandingDir);
      const reloadBranding = (changed: string) => {
        if (changed.startsWith(brandingDir + path.sep)) {
          server.ws.send({ type: "full-reload" });
        }
      };
      server.watcher.on("change", reloadBranding);
      server.watcher.on("add", reloadBranding);
      server.watcher.on("unlink", reloadBranding);

      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url ?? "").split("?")[0];
        if (reqPath === manifestUrl) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
          res.end(buildManifest(readBrand(env), normalizedBase));
          return;
        }
        if (reqPath.startsWith(brandingPrefix)) {
          let decoded = "";
          try {
            decoded = decodeURIComponent(reqPath.slice(brandingPrefix.length));
          } catch {
            res.statusCode = 400;
            res.end("Bad request");
            return;
          }
          const fileName = safeAssetName(decoded);
          if (!fileName || fileName === "brand.json") {
            res.statusCode = 404;
            res.end("Not found");
            return;
          }
          const fullPath = path.resolve(brandingDir, fileName);
          const ext = path.extname(fileName).toLowerCase();
          if (!Object.hasOwn(MIME_BY_EXT, ext) || !fullPath.startsWith(brandingDir + path.sep) || !fs.existsSync(fullPath)) {
            res.status(404).end("Not found");
            return;
          }
          const stat = fs.lstatSync(fullPath);
          if (!stat.isFile() || stat.isSymbolicLink()) {
            res.status(404).end("Not found");
            return;
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", MIME_BY_EXT[ext]);
          fs.createReadStream(fullPath).pipe(res);
          return;
        }
        next();
      });
    },
    generateBundle() {
      const brand = readBrand(env);
      this.emitFile({
        type: "asset",
        fileName: "manifest.webmanifest",
        source: buildManifest(brand, normalizedBase),
      });
      if (!fs.existsSync(brandingDir)) return;
      for (const entry of fs.readdirSync(brandingDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink() || entry.name === "brand.json") continue;
        if (!Object.hasOwn(MIME_BY_EXT, path.extname(entry.name).toLowerCase())) continue;
        this.emitFile({
          type: "asset",
          fileName: `brand-assets/${entry.name}`,
          source: fs.readFileSync(path.join(brandingDir, entry.name)),
        });
      }
    },
  };
}

// Both are overridable by the environment (a reverse proxy may want the app on a
// sub-path), and both default so the dev server starts with no configuration.
// Use WEB_PORT if set; otherwise ignore PORT=8080 (reserved for the API server)
// so a terminal that has loaded the root .env never collides with pnpm dev:api.
const port = Number(
  process.env.WEB_PORT ?? (process.env.PORT && process.env.PORT !== "8080" ? process.env.PORT : "5173"),
);
const basePath = process.env.BASE_PATH ?? "/";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, webRoot, "VITE_");
  return {
    base: basePath,
    plugins: [
      brandingPlugin(basePath, env),
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
      },
      dedupe: ["react", "react-dom"],
    },
    root: webRoot,
    build: {
      outDir: path.resolve(import.meta.dirname, "dist/public"),
      emptyOutDir: true,
    },
    server: {
      port,
      strictPort: true,
      host: "0.0.0.0",
      allowedHosts: true,
      fs: {
        strict: true,
      },
      // Proxy /api to the API server so the SPA and the API appear on one origin
      // during development — relative `fetch("/api/…")` calls work with no CORS,
      // and `ws: true` carries the /api/ws WebSocket upgrade through as well.
      //
      // In production a reverse proxy does this job instead: it serves the built
      // SPA from dist/public and forwards /api to the API server. See
      // docs/operations/vm-deployment-checklist.md.
      //
      // The 8080 target matches the default in apps/api/src/index.ts —
      // change one and you must change the other.
      proxy: {
        "/api": {
          target: "http://localhost:8080",
          changeOrigin: true,
          ws: true,
        },
      },
    },
    preview: {
      port,
      host: "0.0.0.0",
      allowedHosts: true,
    },
  };
});
