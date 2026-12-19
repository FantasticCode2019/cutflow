// Stable API for desktop entry points, CLI scripts and integration tests.
// Media implementations depend directly on their collaborators, never this facade.
export { binary, run } from './media/runtime'
export { probe, prepare, filmstrip } from './media/assets'
export { render } from './media/render'
export { detectSilence } from './silence'
