// lib/alerts/wire.mjs — the real deps of lib/alerts/run.mjs for the cron routes (SERVER-ONLY: the service-role store).
// flags.alerts is the kill switch; the delivery channels are read from the env per call (dormant without keys, O7).
import * as store from './store.mjs';
import { flags, alertChannels } from '../flags.mjs';
import { siteUrl } from '../brand.mjs';

/** @param {(...a: any[]) => void} [log] */
export function alertDeps(log = console.log) {
  return { store, log, enabled: flags.alerts, channels: alertChannels(), siteUrl: siteUrl() };
}
