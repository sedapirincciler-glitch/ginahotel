// The demo never opens a pg connection (PGlite is used instead); db.ts only needs these names to exist
export default { Pool: class {}, types: { setTypeParser() {} } };
