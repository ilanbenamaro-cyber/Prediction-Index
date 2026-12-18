// lib/market-history.mjs — RE-EXPORT SHIM for one release (PR 3.6, CQ P2-1). The module was split:
//   • core/history/derive.js (+ series.js): the PURE derivations (D3: formulas live in core/);
//   • lib/history-store.mjs: the SERVER-ONLY market_history I/O and row builders.
// New code imports those directly; delete this shim once nothing imports it.
export * from '../core/history/derive.js';
export * from './history-store.mjs';
