import type { Signal } from "@angular/core";
import type { LetterBadge } from "@cogno/shared/ui";

/** A workspace as whoever manages workspaces lists it. */
export interface ManagedWorkspaceContract {
  readonly id: string;
  readonly name: string;
  /** The name of its colour in the theme; none while it has no colour of its own. */
  readonly color?: string;
  readonly badge: LetterBadge;
  /** The keys that select it, as the user reads them; empty without a keybinding. */
  readonly shortcutLabel: string;
  /** The default workspace: always there, always first. It is not moved, closed, edited or deleted. */
  readonly isFixed: boolean;
  /** Selected and shown. */
  readonly isActive: boolean;
  /** Has tabs and sessions, on screen or in the background. */
  readonly isOpen: boolean;
  /** It has changes that are not saved, and it does not save by itself. */
  readonly canSave: boolean;
}

/** What a user sets on a workspace. */
export interface WorkspaceDetailsContract {
  readonly name: string;
  readonly color?: string;
}

/**
 * The workspaces of the window, for a feature that manages them. Workspaces
 * themselves are core, like panes and tabs: they exist and are selected
 * without it.
 */
export abstract class WorkspacesPort {
  abstract readonly workspaces: Signal<ReadonlyArray<ManagedWorkspaceContract>>;
  /** Selects the workspace and shows it. */
  abstract show(workspaceId: string): Promise<void>;
  /** Creates a workspace and shows it. */
  abstract create(details: WorkspaceDetailsContract): Promise<void>;
  abstract edit(workspaceId: string, details: WorkspaceDetailsContract): Promise<void>;
  /** Saves the layout the workspace has now. */
  abstract save(workspaceId: string): Promise<void>;
  /** Closes the workspace, after asking while its terminals are busy. */
  abstract close(workspaceId: string): Promise<void>;
  /** Deletes the workspace, after asking while its terminals are busy; true once deleted. */
  abstract delete(workspaceId: string): Promise<boolean>;
  /** Moves a workspace to the place of another, for the time being. */
  abstract reorder(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void>;
  /** Keeps the order the workspaces have now. */
  abstract keepOrder(): Promise<void>;
}
