// lib/probe-fixtures.mjs — ids of rows that live-schema probes insert on purpose (owner ruling R14).
//
// scripts/gates/verify-edges-schema.mjs inserts ONE fixed fake edge (opened event + anchor, append-only, insert-once) on
// DEV only; it is skipped on prod (read-only). Its payload has no legs, so the scorer and verify-scores would fail
// loud on it forever. They skip exactly this (kind 'edge', id) and report the skip; every other malformed payload
// still fails loud (D20).
export const SCHEMA_PROBE_EDGE_ID = 'verify-edges-schema-LEAVE-ME';

/** @param {string} kind @param {string} signalId */
export const isProbeFixture = (kind, signalId) => kind === 'edge' && signalId === SCHEMA_PROBE_EDGE_ID;
