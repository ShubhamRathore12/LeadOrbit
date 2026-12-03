// Import right after 'dotenv/config': fills in URLs on hosts that tell us our public address.
// On Render, RENDER_EXTERNAL_URL is the service's https URL; the API and the web app share it.
const hostUrl = process.env.RENDER_EXTERNAL_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
if (hostUrl) {
  process.env.APP_URL ||= hostUrl;
  process.env.PUBLIC_URL ||= hostUrl;
}
export {};
