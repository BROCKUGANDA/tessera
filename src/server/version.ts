export const API_VERSION = 'v1';
export const APP_VERSION = process.env['APP_VERSION'] || process.env['npm_package_version'] || '1.0.0';
export const RELEASE_COMMIT = process.env['RENDER_GIT_COMMIT'] || process.env['GIT_COMMIT'] || 'unknown';
