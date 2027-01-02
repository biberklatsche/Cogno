import { registerDatabaseMigrations } from "@cogno/core/infrastructure/database/database-migration";
import migration001InitializeWorkspace from "./migrations/001_init_workspace.sql?raw";
import migration002ImportLegacyWorkspace from "./migrations/002_import_legacy_workspace.sql?raw";
import migration003UniqueTerminalSession from "./migrations/003_unique_terminal_session.sql?raw";
import migration004WorkspaceOpenState from "./migrations/004_workspace_open_state.sql?raw";
import migration005TabStack from "./migrations/005_tab_stack.sql?raw";
import migration006DropTabSystemTitle from "./migrations/006_drop_tab_system_title.sql?raw";

export const workspaceDatabaseMigrations = registerDatabaseMigrations("workspace", [
  { name: "init-schema", sql: migration001InitializeWorkspace },
  { name: "import-legacy", sql: migration002ImportLegacyWorkspace, usesLegacy: true },
  { name: "unique-terminal-session", sql: migration003UniqueTerminalSession },
  { name: "workspace-open-state", sql: migration004WorkspaceOpenState },
  { name: "tab-stack", sql: migration005TabStack },
  { name: "drop-tab-system-title", sql: migration006DropTabSystemTitle },
]);
