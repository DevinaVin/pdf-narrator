/** True when the page was opened with `?engine=fake`, as the end-to-end tests do. */
export const isFake = new URLSearchParams(location.search).get('engine') === 'fake'
