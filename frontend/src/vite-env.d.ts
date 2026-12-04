/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the NEXORA REST API. Defaults to "/api" (proxied by Vite in development). */
  readonly VITE_API_BASE_URL?: string
  /** Target of the Vite dev-server proxy for /api. Defaults to http://localhost:4000. */
  readonly VITE_DEV_API_PROXY_TARGET?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
