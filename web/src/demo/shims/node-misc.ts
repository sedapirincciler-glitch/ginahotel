// fs / util / path are only used by code paths the browser demo never runs (migrate from disk, scrypt)
export const readFileSync = () => { throw new Error('demo: no file system'); };
export const readdirSync = readFileSync;
export const promisify = (f: unknown) => f;
export default {};
