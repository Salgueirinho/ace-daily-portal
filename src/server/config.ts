/** One place for the loopback address; ACE_DAILY_PORTAL_PORT lets a dev instance run alongside. */
export const HOST = "127.0.0.1";
export const PORT = Number(process.env.ACE_DAILY_PORTAL_PORT) || 41920;
export const SELF = `http://${HOST}:${PORT}`;
