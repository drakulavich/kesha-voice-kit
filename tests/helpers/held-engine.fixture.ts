import { holdWhile } from "./process";

const engine = Bun.spawn([process.execPath, "-e", holdWhile(), "kesha-held-engine"], { stdout: "ignore", stderr: "ignore" });
console.log(engine.pid);
await engine.exited;
