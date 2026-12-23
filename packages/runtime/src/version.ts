/** Version of the Worker runtime; the CLI pins an LGTM site to one. */
export const RUNTIME_VERSION = "0.1.0";

/**
 * Every platform route of an LGTM site lives under this prefix. The wire
 * protocol under it only ever gains fields and routes, so the newest lgtm.js
 * keeps working against an older deployed runtime.
 */
export const API_PREFIX = "/_lgtm/v1";
