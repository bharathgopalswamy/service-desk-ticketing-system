import { afterEach } from "vitest";
import { closeTestDatabases } from "./helpers.js";

// Every database a test opened is closed (and, on PostgreSQL, dropped) after it.
afterEach(closeTestDatabases);
