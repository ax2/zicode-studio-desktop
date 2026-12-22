import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceApp } from "./studio-app.mjs";

const app = sourceApp("visual-assets");
export const { verify, decode } = app;
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) app.main(process.argv.slice(2));
