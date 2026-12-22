import { fileURLToPath } from "node:url";
import { installCodexFixtureResolver } from "./codex-fixture-resolver.mjs";
import { installCodexFixtureAccountProbe } from "./codex-fixture-helpers.mjs";

const command = fileURLToPath(new URL("./recovery-bin/codex", import.meta.url));
installCodexFixtureResolver(command, "Execution recovery");
installCodexFixtureAccountProbe();
