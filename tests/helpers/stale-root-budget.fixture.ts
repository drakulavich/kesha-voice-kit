import { main } from "../../.claude/hooks/stale-root";

await main(Number(process.argv[2]));
process.exit(0);
