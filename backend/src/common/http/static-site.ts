import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';

interface Req {
  method: string;
  path: string;
}
interface Res {
  sendFile(file: string, options?: { headers?: Record<string, string> }): void;
  setHeader(name: string, value: string): void;
}

/** Vite fingerprints everything under assets/: a new build gets new names. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** index.html and other unhashed files: always revalidate, so deploys show up at once. */
const REVALIDATE = 'no-cache';

/**
 * Serves the built frontend (frontend/dist) from the API server, for
 * single-container deployments such as Cloud Run. Files are served as-is;
 * any other GET outside the API prefix gets index.html so client-side routes
 * survive a reload. Off unless STATIC_DIR points at a build.
 */
export function serveStaticSite(
  app: NestExpressApplication,
  dir: string | undefined,
  apiPrefix: string,
): boolean {
  if (!dir) return false;
  const root = path.resolve(dir);
  const index = path.join(root, 'index.html');
  if (!existsSync(index))
    throw new Error(`STATIC_DIR=${dir} has no index.html`);
  const assets = `${path.join(root, 'assets')}${path.sep}`;
  app.useStaticAssets(root, {
    index: false,
    fallthrough: true,
    setHeaders: (res: Res, file: string) =>
      res.setHeader(
        'Cache-Control',
        file.startsWith(assets) ? IMMUTABLE : REVALIDATE,
      ),
  });
  const api = `/${apiPrefix.replace(/^\/+|\/+$/g, '')}`;
  app.use((req: Req, res: Res, next: () => void) => {
    const isApi = req.path === api || req.path.startsWith(`${api}/`);
    // Paths with an extension are files; a missing one should 404, not get HTML.
    if (req.method !== 'GET' || isApi || path.extname(req.path)) return next();
    res.sendFile(index, { headers: { 'Cache-Control': REVALIDATE } });
  });
  return true;
}
