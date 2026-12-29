#!/usr/bin/env node
/* Store the Google reporting service account key as a Railway variable WITHOUT showing it anywhere.
 *
 *   node scripts/set-google-reporting-credentials.js "<path to the downloaded .json key>" [--service advantage-staging|advantage-auction-platform]
 *
 * Reads the key file, checks it is a service account key, sends it to Railway on standard input (never on a command line, never
 * printed, never written to a file or the repository), and prints ONLY the service account email, which you need in order to
 * share the analytics and search properties with it. Afterwards delete the downloaded key file.
 * Needs the Railway command line signed in and linked (run it from the main repository folder). Default service: production. */
const fs = require('fs'); const { spawnSync } = require('child_process');
const file = process.argv[2]; const si = process.argv.indexOf('--service'); const service = si > 0 ? process.argv[si + 1] : 'advantage-auction-platform';
if (!file || !['advantage-auction-platform', 'advantage-staging'].includes(service)) { console.error('Usage: node scripts/set-google-reporting-credentials.js "<key.json>" [--service advantage-staging|advantage-auction-platform]'); process.exit(2); }
let key; try { key = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error('Could not read that file as JSON.'); process.exit(2); }
if (key.type !== 'service_account' || !key.client_email || !/BEGIN PRIVATE KEY/.test(key.private_key || '')) { console.error('That is not a Google service account key file.'); process.exit(2); }
const RAILWAY = process.env.RAILWAY_BIN || 'railway';
const r = spawnSync(RAILWAY, ['variables', '--service', service, '--environment', 'production', '--set-from-stdin', 'GOOGLE_REPORTING_CREDENTIALS_JSON'], { input: JSON.stringify(key), encoding: 'utf8' });
if (r.status !== 0) { console.error('Railway did not accept the variable (is the Railway command line signed in and linked?). Nothing was printed or saved.'); process.exit(1); }
console.log('Stored in Railway service: ' + service);
console.log('Share your Google Analytics property and Search Console property with this address (read-only):');
console.log('  ' + key.client_email);
console.log('Now delete the downloaded key file.');
