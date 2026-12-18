// lib/ingest/core-transport.mjs — installs the default HTTP transport into core/fetch.js (import for the side effect).
// core/ never touches the network (D3); every entry point that calls a core/ fetcher (lib/compute.mjs,
// lib/backfill.mjs, the scripts) imports this once. Tests inject their own transport with setHttpTransport.
import { setHttpTransport } from '../../core/fetch.js';
import { createHttpTransport } from './http.mjs';

setHttpTransport(createHttpTransport());
