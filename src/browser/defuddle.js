// Chord loads externals with require(), but defuddle/node only exports an
// import condition. Node loads this ESM bridge and resolves the static import.
export { Defuddle } from "defuddle/node";
