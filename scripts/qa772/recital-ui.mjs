// Smoke-test the normal compiled renderer with the same fixtures as
// recital-cards.mjs. The gallery, song selection and timing presets are
// intentionally shared so stale sample IDs cannot address removed songs.
process.argv.push('--compiled-main');
await import('./recital-cards.mjs');
