import { Injectable } from "@angular/core";
import { DatabaseAccess, DatabaseOpenReport } from "@cogno/platform/database";
import { buildDatabaseMigrationIdentifier, DatabaseMigrationContract } from "./database-migration";

/**
 * Hands the migrations to the database when it is opened. Applying them —
 * checksums, transactions, legacy attachment — happens on the Rust side.
 */
@Injectable({ providedIn: "root" })
export class DatabaseMigrationService {
  constructor(private readonly databaseAccess: DatabaseAccess) {}

  /**
   * Opens the application database and brings it up to date.
   * `legacyDatabasePath` is the previous-generation file that import
   * migrations read from; it may not exist.
   */
  openDatabase(
    databaseMigrations: ReadonlyArray<DatabaseMigrationContract>,
    devMode: boolean,
    legacyDatabasePath: string,
  ): Promise<DatabaseOpenReport> {
    const knownMigrationIdentifiers = new Set<string>();
    const migrations = databaseMigrations.map((databaseMigration) => {
      const id = buildDatabaseMigrationIdentifier(databaseMigration);
      if (knownMigrationIdentifiers.has(id)) {
        throw new Error(`Duplicate migration id in code: ${id}`);
      }
      knownMigrationIdentifiers.add(id);
      return { id, sql: databaseMigration.sql, usesLegacy: databaseMigration.usesLegacy ?? false };
    });

    return this.databaseAccess.open(devMode, migrations, legacyDatabasePath);
  }
}
